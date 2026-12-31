import type { Emulator } from './emulator';
import type { NeCpu } from './machine/ne-machine';
import { isCodeSegment, loadNE, segmentLimit, type LoadedNE } from './ne-loader';
import { libraryHandle } from './ne-resources';

/** Modules that are implemented here, not loaded from files */
export const BUILTIN_MODULES = new Set([
  'KERNEL', 'USER', 'GDI', 'KEYBOARD', 'WIN87EM',
  'SHELL', 'COMMDLG', 'DDEML', 'MMSYSTEM', 'LZEXPAND',
  'SOUND', 'TOOLHELP',
]);

export interface NEDllEntry {
  name: string;
  entryPoint: number;
  dataSegSelector: number;
  codeSegSelector: number;
  heapSize: number;
}

/** Search for a DLL in PATH directories via the FileManager. */
async function findNEDllInPath(emu: Emulator, modName: string): Promise<{ data: ArrayBuffer; path: string } | undefined> {
  const pathEnv = emu.envVars.get('PATH') ?? '';
  if (!pathEnv) return undefined;
  const fs = emu.fs;
  const dirs = pathEnv.split(';');
  const modLower = modName.toLowerCase();
  for (const dir of dirs) {
    if (!dir) continue;
    const sep = dir.endsWith('\\') ? '' : '\\';
    for (const ext of ['.dll', '.ocx', '.vbx', '.drv']) {
      const fullPath = dir + sep + modLower + ext;
      const fileInfo = fs.findFile(fullPath, emu.additionalFiles);
      if (!fileInfo) continue;
      // Try synchronous sources first
      if (fileInfo.source === 'additional') {
        const data = emu.additionalFiles.get(fileInfo.name);
        if (data) {
          console.log(`[NE DLL] Found ${modName} in PATH dir ${dir}`);
          return { data, path: fullPath };
        }
      } else if (fileInfo.source === 'external') {
        const ext2 = fs.externalFiles.get(fullPath.toUpperCase());
        if (ext2) {
          console.log(`[NE DLL] Found ${modName} in PATH dir ${dir}`);
          return { data: ext2.data.slice().buffer as ArrayBuffer, path: fullPath };
        }
      } else if (fileInfo.source === 'virtual') {
        // Fetch from IndexedDB (async)
        const buf = await fs.fetchFileData(fileInfo, emu.additionalFiles, fullPath);
        if (buf) {
          console.log(`[NE DLL] Found ${modName} in PATH dir ${dir} (IndexedDB)`);
          return { data: buf, path: fullPath };
        }
      }
    }
  }
  return undefined;
}

/** Set limits and types of the descriptors for a module's segments */
export function mapNESegments(cpu: NeCpu, module: LoadedNE): void {
  for (const seg of module.segments) {
    cpu.segLimits.set(seg.selector, segmentLimit(module, seg));
    cpu.setCode(seg.selector, isCodeSegment(seg));
  }
}

/** Load NE DLLs referenced by the main NE exe. Returns DLL entry points to call. */
export async function loadNEDlls(emu: Emulator): Promise<NEDllEntry[]> {
  if (!emu.ne) return [];

  const ne = emu.ne;
  let nextSelector = ne.nextSelector;
  let thunkAddr = ne.thunkAddrEnd;
  const dllEntries: NEDllEntry[] = [];

  const loadedDlls = ne.libraries;

  for (const modName of ne.moduleNames) {
    if (BUILTIN_MODULES.has(modName)) continue;

    // Look for the DLL in additionalFiles (case-insensitive, try common extensions)
    // File keys may have path prefixes (e.g. "examples/CODEBRAK/VBRUN300.DLL")
    let dllBuf: ArrayBuffer | undefined, path = '';
    const modLower = modName.toLowerCase();
    for (const ext of ['.dll', '.ocx', '.vbx', '.drv']) {
      const target = modLower + ext;
      for (const [key, data] of emu.additionalFiles) {
        // Match by filename (ignoring path prefix), case-insensitive
        const basename = key.replace(/.*[/\\]/, '').toLowerCase();
        if (basename === target) {
          dllBuf = data;
          path = emu.exePath.replace(/[^\\]*$/, '') + basename.toUpperCase();
          break;
        }
      }
      if (dllBuf) break;
    }
    // If not in additionalFiles, search PATH directories via FileManager
    if (!dllBuf) {
      const found = await findNEDllInPath(emu, modName);
      if (found) ({ data: dllBuf, path } = found);
    }
    if (!dllBuf) {
      console.warn(`[NE DLL] Module ${modName} not found`);
      emu.missingDlls.push(modName);
      continue;
    }

    console.log(`[NE DLL] Loading ${modName} at selectorBase=${nextSelector}, thunkAddr=0x${thunkAddr.toString(16)}`);

    const dll = loadNE(dllBuf, emu.memory, {
      selectorBase: nextSelector,
      thunkStartAddr: thunkAddr,
      selectorToBase: ne.selectorToBase,  // share the selector map
    });

    loadedDlls.set(modName, dll);
    nextSelector = dll.nextSelector;
    thunkAddr = dll.thunkAddrEnd;

    addLibrary(emu, dll, dllBuf, path);

    console.log(`[NE DLL] ${modName}: ${dll.segments.length} segments, ${dll.entryPoints.size} exports, ${dll.apiMap.size} imports`);

    // Collect DLL entry point for calling LibMain/LibEntry later
    if (dll.entryPoint) {
      dllEntries.push({
        name: modName,
        entryPoint: dll.entryPoint,
        dataSegSelector: dll.dataSegSelector,
        codeSegSelector: dll.codeSegSelector,
        heapSize: dll.heapSize,
      });
    }

    // Recursively load DLLs that this DLL imports (if any non-builtin)
    for (const subMod of dll.moduleNames) {
      if (!BUILTIN_MODULES.has(subMod) && !loadedDlls.has(subMod)) {
        // Add to moduleNames for processing in next iteration if needed
        // For now, just warn
        console.warn(`[NE DLL] ${modName} imports ${subMod} — nested DLL loading not yet supported`);
      }
    }
  }

  resolveLibraryImports(emu);

  // Update the ne object with new state
  ne.thunkAddrEnd = thunkAddr;
  ne.nextSelector = nextSelector;

  return dllEntries;
}

/** Make the segments, resources and imports of a loaded library known */
export function addLibrary(emu: Emulator, dll: LoadedNE, dllBuf: ArrayBuffer, path: string): void {
  const ne = emu.ne!;
  // Store DLL resources for cross-module resource loading (LoadBitmap etc.)
  emu.neDllResources.push({ instance: libraryHandle(dll), path, resources: dll.resources, arrayBuffer: dllBuf });

  // Record static data end for the DLL's auto-data segment
  // so LocalInit can avoid clobbering initialized global variables
  if (dll.dataSegSelector && dll.autoDataStaticSize > 0) {
    emu.segStaticEnd.set(dll.dataSegSelector, dll.autoDataStaticSize);
  }

  // Track DLL data segment selectors for correct DS in wndProc dispatch
  if (dll.dataSegSelector) {
    emu.neDllDataSegs.add(dll.dataSegSelector);
  }

  // Merge DLL's API thunks (its imports from KERNEL/USER/etc) into the main apiMap
  for (const [addr, info] of dll.apiMap) {
    ne.apiMap.set(addr, info);
  }

  // Add DLL segments to the main segment list (for WILD EIP validation)
  for (const seg of dll.segments) {
    ne.segments.push(seg);
  }
  mapNESegments(emu.cpu as unknown as NeCpu, dll);
}

/** Calls of functions in loaded libraries jump (FAR JMP) to their code */
export function resolveLibraryImports(emu: Emulator): void {
  const ne = emu.ne!;
  let resolved = 0;
  for (const [addr, info] of ne.apiMap) {
    const dll = ne.libraries.get(info.dll);
    if (!dll) continue;

    let ordinal = info.ordinal;
    // Resolve named imports (ordinal=0) via the DLL's resident name table
    if (ordinal === 0 && info.name) {
      const resolved = dll.nameToOrdinal.get(info.name.toUpperCase());
      if (resolved !== undefined) ordinal = resolved;
    }
    const entry = dll.entryPoints.get(ordinal);
    if (!entry) {
      console.warn(`[NE DLL] ${info.dll}:ord_${info.ordinal} not found in DLL entry table`);
      continue;
    }

    const seg = dll.segments[entry.seg - 1];
    if (!seg) {
      console.warn(`[NE DLL] ${info.dll}:ord_${info.ordinal} references invalid segment ${entry.seg}`);
      continue;
    }

    const linearAddr = seg.linearBase + entry.offset;
    const targetSelector = seg.selector;
    const targetOffset = entry.offset;

    // Register a thunk handler that jumps to the DLL code (FAR JMP)
    const key = `${info.dll}:${info.name}`;
    emu.apiDefs.set(key, {
      handler: () => {
        // The FAR CALL pushed IP/CS on the stack — leave them for the DLL's RETF
        emu.cpu.cs = targetSelector;
        emu.cpu.eip = linearAddr;
        return undefined; // don't complete thunk — DLL code will RETF itself
      },
      stackBytes: 0,
    });

    resolved++;
  }

  if (resolved > 0) {
    console.log(`[NE DLL] Resolved ${resolved} exe→DLL imports as FAR JMP thunks`);
  }
}

/**
 * Call the entry point of a library (LibEntry → LibMain). The standard LIBENTRY stub expects: CX=heapSize,
 * DI=hInstance(=dataSegSelector), DS=autoDataSeg, ES:SI=cmdLine. It calls LocalInit then LibMain.
 */
export function initLibrary(emu: Emulator, dllEntry: NEDllEntry): number {
  console.log(`[NE DLL] Calling entry point for ${dllEntry.name} at 0x${dllEntry.entryPoint.toString(16)}`);
  const savedEIP = emu.cpu.eip;
  const savedCS = emu.cpu.cs;
  const savedDS = emu.cpu.ds;
  const savedES = emu.cpu.es;
  const savedECX = emu.cpu.reg[1];
  const savedEDI = emu.cpu.reg[7];
  const savedESI = emu.cpu.reg[6];

  // Set up registers expected by LIBENTRY
  emu.cpu.ds = dllEntry.dataSegSelector;
  emu.cpu.es = emu.ne!.dataSegSelector; // ES:SI = command line (just point somewhere safe)
  emu.cpu.reg[1] = (emu.cpu.reg[1] & 0xFFFF0000) | (dllEntry.heapSize & 0xFFFF); // CX = heapSize
  emu.cpu.reg[7] = (emu.cpu.reg[7] & 0xFFFF0000) | (dllEntry.dataSegSelector & 0xFFFF); // DI = hInstance
  emu.cpu.reg[6] = (emu.cpu.reg[6] & 0xFFFF0000) | 0; // SI = 0 (cmdline offset)

  // Temporarily override DS restoration in callWndProc16
  const origDataSel = emu.ne!.dataSegSelector;
  emu.ne!.dataSegSelector = dllEntry.dataSegSelector;
  const result = emu.callWndProc16(dllEntry.entryPoint, 0, 0, 0, 0);
  emu.ne!.dataSegSelector = origDataSel;
  console.log(`[NE DLL] ${dllEntry.name} entry returned ${result}`);

  // Restore all CPU state
  emu.cpu.eip = savedEIP;
  emu.cpu.cs = savedCS;
  emu.cpu.ds = savedDS;
  emu.cpu.es = savedES;
  emu.cpu.reg[1] = savedECX;
  emu.cpu.reg[7] = savedEDI;
  emu.cpu.reg[6] = savedESI;
  return result ?? 1; // still running: it has not failed
}
