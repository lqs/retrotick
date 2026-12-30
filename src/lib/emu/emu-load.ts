import type { Emulator } from './emulator';
import type { PEInfo } from '../pe/types';
import { loadPE } from './pe-loader';
import { isCodeSegment, loadNE, segmentLimit } from './ne-loader';
import { HALT_THUNK_16, LARGE_BLOCK_FIRST_TILE, SYSTEM_CLASS_PROC_16, THUNK_LINEAR_BASE, THUNK_SELECTOR, TILE_SIZE, WNDPROC_RETURN_THUNK_16 } from './ne-selectors';
import { createNeMachine, type NeCpu } from './machine/ne-machine';
import type { LoadedNE } from './ne-loader';
import { detectCodePage } from './code-page';
import { registerKernel32 } from './win32/kernel32/index';
import { registerUser32 } from './win32/user32/index';
import { registerGdi32 } from './win32/gdi32/index';
import { registerMsvcrt } from './win32/msvcrt';
import { registerAdvapi32 } from './win32/advapi32';
import { registerComctl32 } from './win32/comctl32';
import { registerShell32 } from './win32/shell32';
import { attachKernelPEToEmulator } from './v86/kernel-bootstrap';
import { registerWin16Kernel, registerWin16User, registerWin16Gdi, registerWin16Shell, registerWin16Ddeml, registerWin16Mmsystem, registerWin16Commdlg, registerWin16Keyboard, registerWin16Win87em, registerWin16Sound, registerWin16Ver, registerWin16Commctrl, registerWin16Sconfig, registerWin16Lzexpand, registerWin16Toolhelp } from './win16/index';
import { installHardwareHandlers, installInterruptStub, INT_STUB_SIZE } from './dos/bios-traps';
import { IRQ_GUS, IRQ_SOUND_BLASTER, PcDevices } from './dos/devices';
import { createDosMachine, type DosCpu } from './machine/dos-machine';
import { setupEmsDeviceHeader, EMS_DEVICE_SEG, EMS_ENTRY_OFF } from './dos/ems';
import { setupBiosRom } from './dos/bios-rom';
import { VGA_FONT_8X8_ROM, ROM_FONT_8X8_ADDR, ROM_FONT_8X8_SEG, ROM_FONT_8X8_OFF, ROM_FONT_CGA_ADDR } from './dos/vga-font-data';
import { VGA_FONT_8X16_ROM, ROM_FONT_8X16_ADDR, ROM_FONT_8X16_SEG, ROM_FONT_8X16_OFF } from './dos/vga-font-16';
import { buildThunkTable, preloadStrings } from './emu-thunks-pe';
import { Thread } from './thread';
import { handleNeInterrupt } from './win16/kernel/dos';
import { extractMenus } from '../pe';

import { buildNEThunkTable } from './emu-thunks-ne';
import { loadMZ, loadCOM } from './mz-loader';
import { ArmCPU, SP as ARM_SP, LR as ARM_LR, PC as ARM_PC } from './arm/cpu';
import { registerCoredll, registerWs2 } from './wince/coredll';

interface NEDllEntry {
  name: string;
  entryPoint: number;
  dataSegSelector: number;
  codeSegSelector: number;
  heapSize: number;
}

export async function emuLoad(emu: Emulator, arrayBuffer: ArrayBuffer, peInfo: PEInfo, canvas: HTMLCanvasElement): Promise<void> {
  console.log('[EMU] load() called, arrayBuffer size:', arrayBuffer.byteLength);
  emu.arrayBuffer = arrayBuffer;
  emu.peInfo = peInfo;
  emu.canvas = canvas;

  // Ensure exePath is set (may already be set by ProcessRegistry.register)
  if (!emu.exePath) {
    const name = emu.exeName.replaceAll('/', '\\');
    if (name.includes('\\')) {
      // Name already has path — ensure drive letter prefix
      emu.exePath = /^[A-Za-z]:/.test(name) ? name : 'D:\\' + name;
    } else {
      const cwd = emu.currentDirs.get('D') || 'D:\\';
      emu.exePath = cwd.endsWith('\\') ? cwd + name : cwd + '\\' + name;
    }
  }

  // Set current drive and directory from the exe's path (mirrors real DOS loader behavior)
  const lastBackslash = emu.exePath.lastIndexOf('\\');
  if (lastBackslash >= 2 && emu.exePath[1] === ':') {
    const drive = emu.exePath[0].toUpperCase();
    let dir = emu.exePath.substring(0, lastBackslash);
    // Preserve trailing backslash for root directory (e.g. D:\CMD.EXE → D:\, not D:)
    if (dir.length === 2 && dir[1] === ':') dir += '\\';
    emu.currentDirs.set(drive, dir);
    // DOS sets the current drive to the drive the program was launched from
    emu.currentDrive = drive;
  }

  detectCodePage(peInfo, arrayBuffer);
  emu.canvasCtx = canvas.getContext('2d')!;
  emu.canvasCtx.imageSmoothingEnabled = false;

  // COM (DOS) executable branch
  if (peInfo.isCOM) {
    emu.isDOS = true;
    emu.isConsole = true;
    emu.initConsoleBuffer();
    const cpu = await attachDosMachine(emu);

    const mz = loadCOM(arrayBuffer, emu.memory, emu.shortPath(emu.exePath), {
      soundBlaster: emu.dosEnableSoundBlaster, gus: emu.dosEnableGus,
    }, emu.commandLine);
    setupDosEnvironment(emu, cpu, mz);
    console.log(`[EMU] COM loaded: entry CS:IP=${mz.entryCS.toString(16)}:${mz.entryIP.toString(16)} SS:SP=${mz.entrySS.toString(16)}:${mz.entrySP.toString(16)} imageSize=${mz.imageSize}`);
    return;
  }

  // MZ (DOS) executable branch
  if (peInfo.isMZ && peInfo.mzHeader) {
    emu.isDOS = true;
    emu.isConsole = true;
    emu.initConsoleBuffer();
    const cpu = await attachDosMachine(emu);

    // Make the executable itself available for self-reading (overlay data access)
    // Extract just the filename from exePath for DOS file lookup
    const exeName = emu.exePath.replace(/^.*[\\\/]/, '');
    if (exeName && !emu.additionalFiles.has(exeName)) {
      emu.additionalFiles.set(exeName, arrayBuffer);
    }

    const mz = loadMZ(arrayBuffer, emu.memory, emu.shortPath(emu.exePath), {
      soundBlaster: emu.dosEnableSoundBlaster, gus: emu.dosEnableGus,
    }, emu.commandLine);
    setupDosEnvironment(emu, cpu, mz);

    console.log(`[EMU] MZ loaded: entry CS:IP=${mz.entryCS.toString(16)}:${mz.entryIP.toString(16)} SS:SP=${mz.entrySS.toString(16)}:${mz.entrySP.toString(16)} imageSize=${mz.imageSize}`);
    return;
  }

  // NE (16-bit) executable branch
  if (peInfo.isNE) {
    emu.isNE = true;
    const machine = await createNeMachine();
    const cpu = machine.cpu;
    emu.memory = machine.memory;
    emu.cpu = cpu as unknown as Emulator['cpu'];
    cpu.onInterrupt = vector => handleNeInterrupt(emu, vector);
    emu.ne = loadNE(arrayBuffer, emu.memory, { selectorToBase: cpu.segBases });
    mapNESegments(cpu, emu.ne);
    cpu.setCode(THUNK_SELECTOR, true);
    cpu.installThunks(THUNK_LINEAR_BASE + 1, HALT_THUNK_16);
    cpu.installThunks(HALT_THUNK_16, THUNK_LINEAR_BASE + TILE_SIZE);
    emu.cpu.cs = emu.ne.codeSegSelector;
    emu.cpu.ds = emu.ne.dataSegSelector;
    emu.cpu.es = emu.ne.dataSegSelector;
    emu.cpu.ss = emu.ne.stackSegSelector;
    emu.cpu.eip = emu.ne.entryPoint;
    emu.cpu.reg[4] = emu.ne.stackTop; // ESP = SS:SP linear address

    // NE local heap: within auto-data segment, after static data
    // Ensure local heap never starts at offset 0 (offset 0 is treated as NULL)
    const dsBase = emu.ne.selectorToBase.get(emu.ne.dataSegSelector) || 0;
    const localStart = Math.max(emu.ne.autoDataStaticSize, 4); // min offset 4 (offset 0 = NULL)
    emu.localHeapBase = dsBase + localStart;
    emu.localHeapPtr = emu.localHeapBase;
    // Expand heap to fill gap between static data and stack, if SS == DS.
    // Layout in segment: [static data | heap → ... ← stack]
    const ssBase = emu.ne.selectorToBase.get(emu.ne.stackSegSelector) || 0;
    let heapMax = Math.max(emu.ne.heapSize, 8192);
    if (ssBase === dsBase && emu.ne.stackSize > 0) {
      // Stack bottom offset = stackTop - stackSize (relative to dsBase)
      const stackBottomOff = (emu.ne.stackTop - dsBase) - emu.ne.stackSize;
      const safeHeap = stackBottomOff - localStart - 256; // 256-byte guard
      if (safeHeap > heapMax) heapMax = safeHeap;
    }
    emu.localHeapEnd = emu.localHeapBase + heapMax;

    // Load NE DLLs referenced by the main exe (before setting heap base)
    const neDllEntries = await loadNEDlls(emu);

    // Global heap/virtual allocator after all NE segments (exe + DLLs)
    emu.heapBase = emu.heapPtr = emu.ne.nextSelector * TILE_SIZE;
    emu.virtualBase = emu.virtualPtr = LARGE_BLOCK_FIRST_TILE * TILE_SIZE;

    // Register Win16 API handlers
    registerWin16Kernel(emu);
    registerWin16User(emu);
    registerWin16Gdi(emu);
    registerWin16Shell(emu);
    registerWin16Ddeml(emu);
    registerWin16Mmsystem(emu);
    registerWin16Sound(emu);
    registerWin16Commdlg(emu);
    registerWin16Keyboard(emu);
    registerWin16Win87em(emu);
    registerWin16Ver(emu);
    registerWin16Commctrl(emu);
    registerWin16Sconfig(emu);
    registerWin16Lzexpand(emu);
    registerWin16Toolhelp(emu);

    // Build thunk table for NE (includes thunks from loaded DLLs)
    buildNEThunkTable(emu);

    // Set up HALT thunk — push as far return address
    emu.thunkToApi.set(HALT_THUNK_16, { dll: 'SYSTEM', name: 'HALT', stackBytes: 0 });
    emu.apiDefs.set('SYSTEM:HALT', { handler: () => { emu.exitedNormally = true; emu.halted = true; return 0; }, stackBytes: 0 });

    // Set up WNDPROC_RETURN thunk for 16-bit
    emu.thunkToApi.set(WNDPROC_RETURN_THUNK_16, { dll: 'SYSTEM', name: 'WNDPROC_RETURN', stackBytes: 0 });
    emu.apiDefs.set('SYSTEM:WNDPROC_RETURN', { handler: () => {
      emu.wndProcResult = emu.cpu.reg[0]; // AX
      emu.wndProcDepth--;
      return emu.wndProcResult;
    }, stackBytes: 0 });

    // System classes behave like DefWindowProc when called directly
    const defWindowProc = emu.apiDefs.get('USER:ord_107')!;
    emu.thunkToApi.set(SYSTEM_CLASS_PROC_16, { dll: 'SYSTEM', name: 'CLASS_PROC', stackBytes: defWindowProc.stackBytes });
    emu.apiDefs.set('SYSTEM:CLASS_PROC', defWindowProc);

    // Push halt address as FAR return from WinMain
    emu.cpu.push16(THUNK_SELECTOR);
    emu.cpu.push16(HALT_THUNK_16 - THUNK_LINEAR_BASE);

    rebuildThunkPages(emu);

    // Pre-populate WIN.INI with standard Windows 3.1 defaults (if profile store exists)
    // A real Windows install would have these values; apps like Paintbrush read them
    // and fall back to printer-based calculations when missing, which we can't emulate.
    if (emu.profileStore) {
      const ps = emu.profileStore;
      const winIni = 'win.ini';
      // Screen-sized defaults for Paintbrush (width/height in current unit, positive = direct)
      const defW = Math.round((emu.screenWidth || 640) * 2.54 / 9.6); // pixels → ~cm
      const defH = Math.round((emu.screenHeight || 480) * 2.54 / 9.6);
      if (!ps.getString(winIni, 'Paintbrush', 'width', '')) {
        ps.writeString(winIni, 'Paintbrush', 'width', String(defW));
      }
      if (!ps.getString(winIni, 'Paintbrush', 'height', '')) {
        ps.writeString(winIni, 'Paintbrush', 'height', String(defH));
      }
    }

    // Pre-load menu items from NE resources so GetMenuState works during init
    if (!emu.menuItems) {
      const menus = extractMenus(peInfo, arrayBuffer);
      if (menus.length > 0) {
        emu.menuItems = menus[0].menu.items;
      }
    }

    // Create main thread BEFORE DLL init so thread-delegated getters/setters
    // (wndProcResult, wndProcDepth, etc.) work during callWndProc16
    const mainThread = new Thread(1);
    emu.threads.push(mainThread);
    emu.currentThread = mainThread;

    // Call NE DLL entry points (LibEntry → LibMain) to initialize DLLs
    // The standard LIBENTRY stub expects: CX=heapSize, DI=hInstance(=dataSegSelector),
    // DS=autoDataSeg, ES:SI=cmdLine. It calls LocalInit then LibMain.
    for (const dllEntry of neDllEntries) {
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
      emu.cpu.es = emu.ne.dataSegSelector; // ES:SI = command line (just point somewhere safe)
      emu.cpu.reg[1] = (emu.cpu.reg[1] & 0xFFFF0000) | (dllEntry.heapSize & 0xFFFF); // CX = heapSize
      emu.cpu.reg[7] = (emu.cpu.reg[7] & 0xFFFF0000) | (dllEntry.dataSegSelector & 0xFFFF); // DI = hInstance
      emu.cpu.reg[6] = (emu.cpu.reg[6] & 0xFFFF0000) | 0; // SI = 0 (cmdline offset)

      // Temporarily override DS restoration in callWndProc16
      const origDataSel = emu.ne.dataSegSelector;
      emu.ne.dataSegSelector = dllEntry.dataSegSelector;
      const result = emu.callWndProc16(dllEntry.entryPoint, 0, 0, 0, 0);
      emu.ne.dataSegSelector = origDataSel;
      console.log(`[NE DLL] ${dllEntry.name} entry returned ${result}`);

      // Restore all CPU state
      emu.cpu.eip = savedEIP;
      emu.cpu.cs = savedCS;
      emu.cpu.ds = savedDS;
      emu.cpu.es = savedES;
      emu.cpu.reg[1] = savedECX;
      emu.cpu.reg[7] = savedEDI;
      emu.cpu.reg[6] = savedESI;
    }

    // NE (Win16) programs expect C: as the current drive
    emu.currentDrive = 'C';
    emu.currentDirs.set('C', 'C:\\');

    // Allocate a default DTA for NE apps using DOS3Call (FindFirst/FindNext)
    // The DTA is 43 bytes; place it in the heap area
    const dtaAddr = emu.allocHeap(128);
    emu._dosDTA = dtaAddr;

    console.log(`[EMU] NE loaded: entry=0x${emu.ne.entryPoint.toString(16)} CS=${emu.ne.codeSegSelector} SS=${emu.ne.stackSegSelector} DS=${emu.ne.dataSegSelector} heapBase=0x${emu.heapBase.toString(16)}`);
    return;
  }

  // ARM (WinCE) executable branch
  const IMAGE_FILE_MACHINE_ARM = 0x01C0;
  if (peInfo.coffHeader.machine === IMAGE_FILE_MACHINE_ARM) {
    emuLoadARM(emu, arrayBuffer, peInfo);
    return;
  }

  const IMAGE_SUBSYSTEM_WINDOWS_CUI = 3;
  if (peInfo.optionalHeader.subsystem === IMAGE_SUBSYSTEM_WINDOWS_CUI) {
    emu.isConsole = true;
    emu.initConsoleBuffer();
  }

  await attachKernelPEToEmulator(emu, arrayBuffer, peInfo);
}

/** Search for a DLL in PATH directories via the FileManager. */
async function findNEDllInPath(emu: Emulator, modName: string): Promise<ArrayBuffer | undefined> {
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
          return data;
        }
      } else if (fileInfo.source === 'external') {
        const ext2 = fs.externalFiles.get(fullPath.toUpperCase());
        if (ext2) {
          console.log(`[NE DLL] Found ${modName} in PATH dir ${dir}`);
          return ext2.data.buffer.slice(ext2.data.byteOffset, ext2.data.byteOffset + ext2.data.byteLength) as ArrayBuffer;
        }
      } else if (fileInfo.source === 'virtual') {
        // Fetch from IndexedDB (async)
        const buf = await fs.fetchFileData(fileInfo, emu.additionalFiles, fullPath);
        if (buf) {
          console.log(`[NE DLL] Found ${modName} in PATH dir ${dir} (IndexedDB)`);
          return buf;
        }
      }
    }
  }
  return undefined;
}

/** Set limits and types of the descriptors for a module's segments */
function mapNESegments(cpu: NeCpu, module: LoadedNE): void {
  for (const seg of module.segments) {
    cpu.segLimits.set(seg.selector, segmentLimit(module, seg));
    cpu.setCode(seg.selector, isCodeSegment(seg));
  }
}

/** Load NE DLLs referenced by the main NE exe. Returns DLL entry points to call. */
async function loadNEDlls(emu: Emulator): Promise<NEDllEntry[]> {
  if (!emu.ne) return [];

  const ne = emu.ne;
  let nextSelector = ne.nextSelector;
  let thunkAddr = ne.thunkAddrEnd;
  const dllEntries: NEDllEntry[] = [];

  // Built-in modules handled by JS stubs — don't try to load these as DLLs
  const builtinModules = new Set([
    'KERNEL', 'USER', 'GDI', 'KEYBOARD', 'WIN87EM',
    'SHELL', 'COMMDLG', 'DDEML', 'MMSYSTEM', 'LZEXPAND',
    'SOUND', 'TOOLHELP',
  ]);

  // Store loaded DLL info for resolving imports
  const loadedDlls = new Map<string, LoadedNE>();

  for (const modName of ne.moduleNames) {
    if (builtinModules.has(modName)) continue;

    // Look for the DLL in additionalFiles (case-insensitive, try common extensions)
    // File keys may have path prefixes (e.g. "examples/CODEBRAK/VBRUN300.DLL")
    let dllBuf: ArrayBuffer | undefined;
    const modLower = modName.toLowerCase();
    for (const ext of ['.dll', '.ocx', '.vbx', '.drv']) {
      const target = modLower + ext;
      for (const [key, data] of emu.additionalFiles) {
        // Match by filename (ignoring path prefix), case-insensitive
        const basename = key.replace(/.*[/\\]/, '').toLowerCase();
        if (basename === target) {
          dllBuf = data;
          break;
        }
      }
      if (dllBuf) break;
    }
    // If not in additionalFiles, search PATH directories via FileManager
    if (!dllBuf) {
      dllBuf = await findNEDllInPath(emu, modName);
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

    // Store DLL resources for cross-module resource loading (LoadBitmap etc.)
    if (dll.resources.length > 0) {
      emu.neDllResources.push({ resources: dll.resources, arrayBuffer: dllBuf });
    }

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
      if (!builtinModules.has(subMod) && !loadedDlls.has(subMod)) {
        // Add to moduleNames for processing in next iteration if needed
        // For now, just warn
        console.warn(`[NE DLL] ${modName} imports ${subMod} — nested DLL loading not yet supported`);
      }
    }
  }

  // Resolve exe→DLL imports: for thunks that reference loaded DLLs,
  // register thunk handlers that perform a FAR JMP to the DLL's actual code.
  let resolved = 0;
  for (const [addr, info] of ne.apiMap) {
    const dll = loadedDlls.get(info.dll);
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

  // Update the ne object with new state
  ne.thunkAddrEnd = thunkAddr;
  ne.nextSelector = nextSelector;

  return dllEntries;
}

/** Set up DOS environment (CPU, BDA, IVT, heap, audio) shared by MZ and COM loaders. */
/** Give the program a fresh PC; returns its CPU */
async function attachDosMachine(emu: Emulator): Promise<DosCpu> {
  const devices = new PcDevices(emu);
  const { cpu, memory } = await createDosMachine(devices);
  emu.dosDevices = devices;
  emu.memory = memory;
  emu.cpu = cpu as unknown as Emulator['cpu'];
  return cpu;
}

function setupDosEnvironment(emu: Emulator, cpu: DosCpu, mz: import('./mz-loader').LoadedMZ): void {
  emu._dosLoadSegment = mz.loadSegment;
  emu._dosPSP = mz.loadSegment;
  emu._dosImageSize = mz.imageSize;
  emu._dosMcbFirstSeg = mz.mcbFirstSeg;

  emu.cpu.cs = mz.entryCS;
  emu.cpu.ds = mz.loadSegment; // PSP segment (DOS convention: DS=ES=PSP)
  emu.cpu.es = mz.loadSegment; // PSP segment
  emu.cpu.ss = mz.entrySS;
  emu.cpu.eip = (emu.cpu.segBase(mz.entryCS)) + mz.entryIP;
  emu.cpu.reg[4] = mz.entrySP; // SP
  // Programs start with interrupts enabled
  emu.cpu.setFlags(emu.cpu.getFlags() | 0x0200);

  // Set up video memory area (B800:0000)
  for (let i = 0; i < emu.screenCols * emu.screenRows; i++) {
    emu.memory.writeU8(0xB8000 + i * 2, 0x20);
    emu.memory.writeU8(0xB8000 + i * 2 + 1, 0x07);
  }

  // Enable Mode X (unchained VGA) detection
  emu.initVgaModeXHook();

  // Minimal ROM BIOS signatures at F0000-FFFFF: date, machine ID, copyright,
  // reset JMP, default IRET/IRQ0 stubs, 1.44MB floppy parameter table. Runs
  // before the per-interrupt stubs and BIOS config table below; any overlap
  // with subsequent writes is intentional (the later, more-specific writes
  // win).
  setupBiosRom(emu.memory);

  // Set up per-interrupt BIOS stubs at F000:i*5
  const IRET_SEG = 0xF000;
  const BIOS_BASE = IRET_SEG * 16;
  for (let i = 0; i < 256; i++) installInterruptStub(cpu, emu, i, BIOS_BASE + i * INT_STUB_SIZE);

  // Shared default IRET stub at F000:0500 — a single IRET (0xCF).
  // Unused high-numbered interrupts all point here so DOS extenders like
  // DOS/4GW can find duplicate IVT entries (their way of detecting which
  // vectors are unhooked). Without this, every vector is unique and DOS4GW's
  // IVT scan loops forever.
  const SHARED_IRET_OFF = 0x0500;
  emu.memory.writeU8(BIOS_BASE + SHARED_IRET_OFF, 0xCF); // IRET
  const sharedVec = (IRET_SEG << 16) | SHARED_IRET_OFF;

  // Interrupts that MUST keep unique stubs (actively handled by JS or hooked by programs):
  const activeInts = new Set([
    0x00, 0x01, 0x02, 0x03, 0x04, 0x06, // CPU exceptions
    0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F, // IRQ 0-7
    0x10, 0x12, 0x13, 0x15, 0x16, 0x19, 0x1A, 0x1B, 0x1C, 0x1F, // BIOS services
    0x20, 0x21, 0x25, 0x26, 0x27, 0x2A, 0x2F, 0x31, 0x33, // DOS
    0x43, 0x67, 0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, // IRQ 8-15 + EMS
    0x79, 0x7F, // Custom
  ]);

  const defaultVec = new Map<number, number>();
  for (let i = 0; i < 256; i++) {
    if (activeInts.has(i)) {
      defaultVec.set(i, (IRET_SEG << 16) | (i * 5));
    } else {
      defaultVec.set(i, sharedVec);
    }
  }

  // DOS-originated interrupts get stubs in a "DOS kernel" segment (0x0050)
  // instead of F000 BIOS ROM. Programs with anti-tamper code (e.g. KeyMaker)
  // check IVT segments to verify a real DOS environment.
  const DOS_KERNEL_SEG = 0x0050;
  const DOS_KERNEL_BASE = DOS_KERNEL_SEG * 16; // linear 0x500 (right after BDA)
  const dosInts = [0x20, 0x21, 0x25, 0x26, 0x27, 0x2F];
  for (let idx = 0; idx < dosInts.length; idx++) {
    const intNum = dosInts[idx];
    const off = idx * INT_STUB_SIZE;
    installInterruptStub(cpu, emu, intNum, DOS_KERNEL_BASE + off);
    defaultVec.set(intNum, (DOS_KERNEL_SEG << 16) | off);
  }

  for (const [vector, address] of installHardwareHandlers(cpu, emu)) defaultVec.set(vector, address);

  for (let i = 0; i < 256; i++) {
    const vec = defaultVec.get(i)!;
    emu.memory.writeU16(i * 4, vec & 0xFFFF);
    emu.memory.writeU16(i * 4 + 2, (vec >>> 16) & 0xFFFF);
    emu._dosBiosDefaultVectors.set(i, vec);
    emu._dosIntVectors.set(i, vec);
  }

  // EMS device name signature at INT 67h handler + 0x0A.
  // Programs detect EMS by checking for "EMMXXXX0" at the handler segment:000A.
  if (emu.dosEnableEms) {
    const int67vec = defaultVec.get(0x67)!;
    const int67seg = (int67vec >>> 16) & 0xFFFF;
    const int67lin = int67seg * 16;
    const sig = 'EMMXXXX0';
    for (let i = 0; i < sig.length; i++) {
      emu.memory.writeU8(int67lin + 0x0A + i, sig.charCodeAt(i));
    }
  }

  // BDA (BIOS Data Area) at 0040:0000
  emu.memory.writeU8(0x0449, 0x03);
  emu.memory.writeU16(0x044A, 80);
  emu.memory.writeU16(0x044C, 80 * 25 * 2);
  emu.memory.writeU16(0x044E, 0);
  emu.memory.writeU16(0x0450, 0);
  emu.memory.writeU8(0x0460, 15);
  emu.memory.writeU8(0x0461, 14);
  emu.memory.writeU8(0x0462, 0);
  emu.memory.writeU16(0x0463, 0x3D4);
  emu.memory.writeU8(0x0465, 0x29);
  emu.memory.writeU8(0x0466, 0x30);
  emu.memory.writeU8(0x0484, 24);
  emu.memory.writeU16(0x0485, 16);
  emu.memory.writeU8(0x0487, 0x60);
  emu.memory.writeU8(0x0489, 0x21);
  // Keyboard buffer
  emu.memory.writeU16(0x041A, 0x1E);
  emu.memory.writeU16(0x041C, 0x1E);
  emu.memory.writeU16(0x0480, 0x1E);
  emu.memory.writeU16(0x0482, 0x3E);
  emu.memory.writeU8(0x0417, 0x00);
  emu.memory.writeU8(0x0418, 0x00);
  emu.memory.writeU8(0x0496, 0x10);
  // BDA 40:7B — feature byte 2. Bit 5 (0x20) = Virtual DMA Services (VDS)
  // available. FT2 / Triton-bound programs check this before calling INT 4Bh
  // AX=81xx. We implement a minimal VDS that maps physical=linear (flat mem).
  emu.memory.writeU8(0x047B, 0x20);
  // BIOS configuration table at F000:0600
  const biosCfg = 0xF0000 + 0x0600;
  emu.memory.writeU8(biosCfg + 0, 0x08);
  emu.memory.writeU8(biosCfg + 1, 0xFC);
  emu.memory.writeU8(biosCfg + 2, 0x00);
  emu.memory.writeU8(biosCfg + 3, 0x00);
  emu.memory.writeU8(biosCfg + 4, 0x00);
  emu.memory.writeU8(biosCfg + 5, 0x10);
  emu.memory.writeU8(biosCfg + 6, 0x00);
  emu.memory.writeU8(biosCfg + 7, 0x00);
  emu.memory.writeU8(biosCfg + 8, 0x00);
  // VGA Static Functionality Table at F000:0700
  const sftBase = 0xF0000 + 0x0700;
  emu.memory.writeU8(sftBase + 0x00, 0xFF);
  emu.memory.writeU8(sftBase + 0x01, 0xE0);
  emu.memory.writeU8(sftBase + 0x02, 0x0F);
  emu.memory.writeU8(sftBase + 0x03, 0x00);
  emu.memory.writeU8(sftBase + 0x04, 0x00);
  emu.memory.writeU8(sftBase + 0x05, 0x00);
  emu.memory.writeU8(sftBase + 0x06, 0x00);
  emu.memory.writeU8(sftBase + 0x07, 0x07);
  emu.memory.writeU8(sftBase + 0x08, 0x02);
  emu.memory.writeU8(sftBase + 0x09, 0x08);
  emu.memory.writeU8(sftBase + 0x0A, 0xE7);
  emu.memory.writeU8(sftBase + 0x0B, 0x0F);
  emu.memory.writeU8(sftBase + 0x0C, 0x00);
  emu.memory.writeU8(sftBase + 0x0D, 0x00);
  emu.memory.writeU8(sftBase + 0x0E, 0x00);
  emu.memory.writeU8(sftBase + 0x0F, 0x00);


  if (emu.dosEnableEms) {
    // EMS device driver header at E000:0000 so programs can detect EMS
    // by checking the device name "EMMXXXX0" at INT 67h segment:000Ah.
    setupEmsDeviceHeader(emu.memory);
    // Override INT 67h vector to point to E000 segment (after the IVT loop)
    const emsVec = (EMS_DEVICE_SEG << 16) | EMS_ENTRY_OFF;
    installInterruptStub(cpu, emu, 0x67, EMS_DEVICE_SEG * 16 + EMS_ENTRY_OFF);
    emu.memory.writeU16(0x67 * 4, EMS_ENTRY_OFF);
    emu.memory.writeU16(0x67 * 4 + 2, EMS_DEVICE_SEG);
    emu._dosBiosDefaultVectors.set(0x67, emsVec);
    emu._dosIntVectors.set(0x67, emsVec);
  }

  // Write VGA 8x8 ROM font to F000:1000 (2048 bytes, 256 chars × 8 bytes)
  for (let i = 0; i < VGA_FONT_8X8_ROM.length; i++) {
    emu.memory.writeU8(ROM_FONT_8X8_ADDR + i, VGA_FONT_8X8_ROM[i]);
  }
  // Also write chars 0-127 at F000:FA6E (standard IBM CGA font address)
  // Many DOS programs hardcode this address to read font data directly
  for (let i = 0; i < 128 * 8; i++) {
    emu.memory.writeU8(ROM_FONT_CGA_ADDR + i, VGA_FONT_8X8_ROM[i]);
  }
  // Write VGA 8x16 ROM font to F000:2000 (4096 bytes, 256 chars × 16 bytes)
  for (let i = 0; i < VGA_FONT_8X16_ROM.length; i++) {
    emu.memory.writeU8(ROM_FONT_8X16_ADDR + i, VGA_FONT_8X16_ROM[i]);
  }
  // INT 43h → points to current font (8x16 font for default 80x25 text mode)
  emu.memory.writeU16(0x43 * 4, ROM_FONT_8X16_OFF);
  emu.memory.writeU16(0x43 * 4 + 2, ROM_FONT_8X16_SEG);
  emu._dosIntVectors.set(0x43, (ROM_FONT_8X16_SEG << 16) | ROM_FONT_8X16_OFF);
  // INT 1Fh → points to chars 128-255 of the 8x8 font (F000:1400)
  const FONT_HI_OFF = ROM_FONT_8X8_OFF + 128 * 8; // 0x1400
  emu.memory.writeU16(0x1F * 4, FONT_HI_OFF);
  emu.memory.writeU16(0x1F * 4 + 2, ROM_FONT_8X8_SEG);
  emu._dosIntVectors.set(0x1F, (ROM_FONT_8X8_SEG << 16) | FONT_HI_OFF);

  // UCDOS stub — fake TSR for UCDOS-dependent programs.
  // Programs do INT 21h AH=35h AL=79h to get INT 79h handler → ES:BX,
  // then check ES:[0104h] == "TP" (absolute offset 0x0104 within the segment).
  // Place stub in BIOS ROM area at F000:0900. The "TP" signature goes at
  // offset 0x0104 relative to the handler's SEGMENT base, i.e., F000:0104.
  // F000:0104 = linear 0xF0104 — this is in the BIOS stubs area (INT 0x20's
  // stub is at F000:0x64 = 100*5, so 0x0104 is within the stub region but
  // those stubs only use 5 bytes each, so byte 0x0104 is the 5th byte of
  // INT 0x33's stub (unused padding). Safe to write here.
  const UCDOS_STUB_SEG = 0xF000;
  const UCDOS_STUB_OFF = 0x0900;
  const ucdosLin = UCDOS_STUB_SEG * 16 + UCDOS_STUB_OFF;
  installInterruptStub(cpu, emu, 0x79, ucdosLin);
  // "TP" signature at SEG:0104 = F000:0104 = linear 0xF0104
  const sigAddr = UCDOS_STUB_SEG * 16 + 0x0104;
  emu.memory.writeU8(sigAddr, 0x54);     // 'T'
  emu.memory.writeU8(sigAddr + 1, 0x50); // 'P'
  // Point INT 79h to our stub
  emu.memory.writeU16(0x79 * 4, UCDOS_STUB_OFF);
  emu.memory.writeU16(0x79 * 4 + 2, UCDOS_STUB_SEG);
  emu._dosIntVectors.set(0x79, (UCDOS_STUB_SEG << 16) | UCDOS_STUB_OFF);
  emu._dosUcdosStubSeg = UCDOS_STUB_SEG;
  // Register the UCDOS stub as the "BIOS default" so the dispatch code
  // falls through to our JS handleInt79 instead of jumping to the IRET stub.
  const ucdosVec = (UCDOS_STUB_SEG << 16) | UCDOS_STUB_OFF;
  emu._dosBiosDefaultVectors.set(0x79, ucdosVec);

  // Equipment list and memory size
  // Bit 1 = FPU present (required: DOS/4GW checks INT 75h handler's first byte
  // for 0x9B/FWAIT to detect FPU; programs also read this via INT 11h)
  emu.memory.writeU16(0x0410, 0x0023);
  emu.memory.writeU16(0x0413, 640);

  // INT 75h (FPU exception / IRQ 13) stub: DOS/4GW reads the first byte of the
  // INT 75h handler and checks for 0x9B (FWAIT opcode) to detect FPU presence.
  // Write FWAIT+IRET at the handler address so the check passes.
  {
    const int75off = 0x75 * 5;
    emu.memory.writeU8(BIOS_BASE + int75off, 0x9B); // FWAIT
    emu.memory.writeU8(BIOS_BASE + int75off + 1, 0xCF); // IRET
  }

  emu._dosLastTimerTick = performance.now();

  // Heap/virtual allocator
  const imageEnd = mz.loadSegment * 16 + mz.imageSize + 0x100;
  emu.heapBase = ((imageEnd + 0xF) & ~0xF);
  emu.heapPtr = emu.heapBase;
  emu.virtualBase = 0x00080000;
  emu.virtualPtr = emu.virtualBase;

  // Wire Sound Blaster DMA
  // DMA reads are physical-address reads: real DMA controllers bypass the
  // CPU's MMU. Under paging (VCPI / DPMI clients), readU8 would walk page
  // tables and return wrong data whenever the DMA source sits in a non-
  // identity-mapped page.
  emu.dosAudio.readMemory = (addr: number) => emu.memory.readPhysicalU8(addr);
  emu.dosAudio.writeMemory = (addr: number, val: number) => emu.memory.writeU8(addr, val);
  emu.dosAudio.onSBIRQ = () => cpu.pic.raise(IRQ_SOUND_BLASTER);
  emu.dosAudio.onGUSIRQ = () => cpu.pic.raise(IRQ_GUS);
  emu.dosAudio.gus.readMemory = (addr: number) => emu.memory.readPhysicalU8(addr);
}

/** Rebuild the thunk page set from current thunkToApi entries. */
export function rebuildThunkPages(emu: Emulator): void {
  emu.thunkPages.clear();
  for (const addr of emu.thunkToApi.keys()) {
    emu.thunkPages.add(addr >>> 12);
  }
}

export function emuFindResourceEntry(emu: Emulator, typeId: number | string, nameId: number | string): { dataRva: number; dataSize: number } | null {
  return findResourceInDir(emu, emu.pe.imageBase, emu.pe.resourceRva, typeId, nameId);
}

export function emuFindResourceEntryForModule(emu: Emulator, imageBase: number, resourceRva: number, typeId: number | string, nameId: number | string): { dataRva: number; dataSize: number } | null {
  return findResourceInDir(emu, imageBase, resourceRva, typeId, nameId);
}

function findResourceInDir(emu: Emulator, imageBase: number, resRva: number, typeId: number | string, nameId: number | string): { dataRva: number; dataSize: number } | null {
  if (!resRva) return null;
  const base = imageBase + resRva;

  const nameIsString = typeof nameId === 'string';
  const nameUpper = nameIsString ? (nameId as string).toUpperCase() : '';
  const typeIsString = typeof typeId === 'string';
  const typeUpper = typeIsString ? (typeId as string).toUpperCase() : '';

  // Level 1: Resource types
  const numNamed1 = emu.memory.readU16(base + 12);
  const numId1 = emu.memory.readU16(base + 14);
  let offset1 = base + 16;

  for (let i = 0; i < numNamed1 + numId1; i++) {
    const id = emu.memory.readU32(offset1);
    const off = emu.memory.readU32(offset1 + 4);
    offset1 += 8;

    // Match type: numeric or string
    let typeMatch = false;
    if (typeIsString) {
      if (id & 0x80000000) {
        const strAddr = base + (id & 0x7FFFFFFF);
        const strLen = emu.memory.readU16(strAddr);
        let s = '';
        for (let k = 0; k < strLen; k++) {
          s += String.fromCharCode(emu.memory.readU16(strAddr + 2 + k * 2));
        }
        typeMatch = s.toUpperCase() === typeUpper;
      }
    } else {
      typeMatch = id === typeId;
    }
    if (!typeMatch) continue;
    if (!(off & 0x80000000)) continue;

    // Level 2: Resource names/IDs
    const dir2 = base + (off & 0x7FFFFFFF);
    const numNamed2 = emu.memory.readU16(dir2 + 12);
    const numId2 = emu.memory.readU16(dir2 + 14);
    let offset2 = dir2 + 16;

    for (let j = 0; j < numNamed2 + numId2; j++) {
      const id2 = emu.memory.readU32(offset2);
      const off2 = emu.memory.readU32(offset2 + 4);
      offset2 += 8;

      let match = false;
      if (nameIsString) {
        if (id2 & 0x80000000) {
          const addr = base + (id2 & 0x7FFFFFFF);
          const len = emu.memory.readU16(addr);
          let s = '';
          for (let k = 0; k < len; k++) {
            s += String.fromCharCode(emu.memory.readU16(addr + 2 + k * 2));
          }
          match = s.toUpperCase() === nameUpper;
        }
      } else {
        if (!(id2 & 0x80000000) && id2 === nameId) {
          match = true;
        }
      }

      if (!match) continue;

      if (!(off2 & 0x80000000)) {
        const dataEntry = base + off2;
        return {
          dataRva: emu.memory.readU32(dataEntry),
          dataSize: emu.memory.readU32(dataEntry + 4),
        };
      }

      // Level 3: Language — prefer configured locale, then same primary language, then English, then neutral
      const dir3 = base + (off2 & 0x7FFFFFFF);
      const numNamed3 = emu.memory.readU16(dir3 + 12);
      const numId3 = emu.memory.readU16(dir3 + 14);
      const totalLangs = numNamed3 + numId3;

      if (totalLangs > 0) {
        const cfgLcid = emu.configuredLcid;
        const cfgPrimary = cfgLcid & 0x3FF;
        let bestIdx = 0;
        let bestScore = 0; // default: first found
        for (let k = 0; k < totalLangs; k++) {
          const langId = emu.memory.readU32(dir3 + 16 + k * 8);
          let score = 1;
          if (langId === cfgLcid) score = 5;                              // exact match
          else if ((langId & 0x3FF) === cfgPrimary) score = 4;            // same primary language
          else if (langId === 0x0409 || (langId & 0x3FF) === 0x09) score = 3; // English fallback
          else if (langId === 0) score = 2;                               // neutral
          if (score > bestScore) { bestScore = score; bestIdx = k; }
        }
        const off3 = emu.memory.readU32(dir3 + 16 + bestIdx * 8 + 4);
        if (off3 & 0x80000000) continue;

        const dataEntry = base + off3;
        return {
          dataRva: emu.memory.readU32(dataEntry),
          dataSize: emu.memory.readU32(dataEntry + 4),
        };
      }
    }
  }
  return null;
}

function emuLoadARM(emu: Emulator, arrayBuffer: ArrayBuffer, peInfo: PEInfo): void {
  emu.isARM = true;

  // Create ARM CPU
  const armCpu = new ArmCPU(emu.memory);
  armCpu.emu = emu;
  emu.armCpu = armCpu;

  // Load PE into memory (reuse existing loader — it's architecture-neutral)
  emu.pe = loadPE(arrayBuffer, emu.memory);
  console.log(`[EMU] ARM/WinCE PE loaded: imageBase=0x${emu.pe.imageBase.toString(16)} entry=0x${emu.pe.entryPoint.toString(16)} thunkBase=0x${emu.pe.thunkBase.toString(16)} sizeOfImage=0x${emu.pe.sizeOfImage.toString(16)} apis=${emu.pe.apiMap.size}`);

  // Initialize heap after PE image
  emu.heapBase = ((emu.pe.stackTop + 0x10000 + 0xFFFF) & ~0xFFFF) >>> 0;
  emu.heapPtr = emu.heapBase;
  emu.virtualBase = ((emu.heapBase + 0x1000000 + 0xFFF) & ~0xFFF) >>> 0;
  emu.virtualPtr = emu.virtualBase;
  console.log(`[EMU] ARM stack top: 0x${emu.pe.stackTop.toString(16)}, heap base: 0x${emu.heapBase.toString(16)}, virtual base: 0x${emu.virtualBase.toString(16)}`);

  // Initialize dynamic thunk allocator
  emu.dynamicThunkPtr = ((emu.pe.thunkBase + emu.pe.apiMap.size * 4 + 0xFFF) & ~0xFFF) >>> 0;

  // Register standard Win32 API handlers first — these provide the real GDI/user32
  // implementations (OffscreenCanvas, bitmap selection, etc.). Then COREDLL copies
  // relevant handlers from these DLL namespaces into the COREDLL.DLL namespace,
  // and adds WinCE-specific functions (CRT, etc.).
  registerKernel32(emu);
  registerUser32(emu);
  registerGdi32(emu);
  registerMsvcrt(emu);
  registerAdvapi32(emu);
  registerComctl32(emu);
  registerShell32(emu);

  // Register COREDLL API handlers (copies from Win32 DLLs + WinCE-specific)
  registerCoredll(emu);
  registerWs2(emu);

  // Build thunk dispatch table
  buildThunkTable(emu);
  rebuildThunkPages(emu);

  // Pre-extract string resources
  preloadStrings(emu);

  // Initialize ARM registers
  armCpu.reg[ARM_SP] = emu.pe.stackTop;
  armCpu.reg[ARM_PC] = emu.pe.entryPoint;
  // WinMain args: hInstance, hPrevInstance, lpCmdLine, nCmdShow
  armCpu.reg[0] = emu.pe.imageBase; // hInstance
  armCpu.reg[1] = 0;               // hPrevInstance
  armCpu.reg[2] = 0;               // lpCmdLine
  armCpu.reg[3] = 5;               // nCmdShow = SW_SHOW
  // Set LR to 0 — when WinMain returns, it means the process should exit.
  // The ARM tick loop detects PC=0 and treats it as ExitProcess.
  armCpu.reg[ARM_LR] = 0;

  // Set screen size
  emu.screenWidth = emu.screenWidth || 240;
  emu.screenHeight = emu.screenHeight || 320;

  console.log(`[EMU] ARM entry: PC=0x${armCpu.reg[ARM_PC].toString(16)} SP=0x${armCpu.reg[ARM_SP].toString(16)} R0=0x${armCpu.reg[0].toString(16)}`);
}
