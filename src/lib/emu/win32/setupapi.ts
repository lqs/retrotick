import type { Emulator } from '../emulator';
import { decodeMBCS, encodeMBCS } from '../memory';
import { InfText, type InfLine } from '../../inf-text';
import { changeRegistry, copyFiles, expandInf, filesToCopy, filesToDelete, infNumber, joinPath, type FileCopy, type OpenInf } from './inf-install';
import { ERROR_FILE_NOT_FOUND, ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_HANDLE } from './types';

const INVALID_HANDLE_VALUE = 0xFFFFFFFF;
const ERROR_SECTION_NOT_FOUND = 0xE0000101, ERROR_LINE_NOT_FOUND = 0xE0000102;
const SPINST_REGISTRY = 4, SPINST_FILES = 0x10;
const FILEOP_DOIT = 1;
const UTF16_MARK = 0xFEFF;
// INFCONTEXT: the file twice, the section and the line
const CONTEXT_CURRENT = 4, CONTEXT_SECTION = 8, CONTEXT_LINE = 12;

interface FileQueue { copies: FileCopy[] }

/** INF files and what they install. The copying is not reported to the program's callback, and nothing asks for disks. */
export function registerSetupapi(emu: Emulator): void {
  const setupapi = emu.registerDll('SETUPAPI.DLL'), { memory } = emu;
  setupapi.register('SetupDiGetClassDevsA', 4, () => INVALID_HANDLE_VALUE);
  setupapi.register('SetupDiEnumDeviceInfo', 3, () => 0);
  setupapi.register('SetupDiOpenDevRegKey', 6, () => INVALID_HANDLE_VALUE);

  const getInf = (handle: number) => emu.handles.get<OpenInf>(handle);
  const fail = (error: number): 0 => { emu.lastError = error; return 0; };

  /** Read a file as the last step of a handler, which returns what `use` gives */
  const withText = (path: string, use: (text: string | null) => number): number | undefined => {
    const file = emu.fs.findFile(path, emu.additionalFiles);
    if (!file) return use(null);
    const decode = (data: Uint8Array): string =>
      data[0] === (UTF16_MARK & 0xFF) && data[1] === UTF16_MARK >> 8 ? new TextDecoder('utf-16le').decode(data) : decodeMBCS(data);
    const loaded = emu.fs.loadedData(file, emu.additionalFiles, path);
    if (loaded) return use(decode(loaded));
    const complete = emu.suspendCall();
    emu.fs.fetchFileData(file, emu.additionalFiles, path).catch(() => null)
      .then(data => complete(() => use(data && decode(new Uint8Array(data)))));
    return undefined;
  };
  /** Without a folder, the file is one of those of Windows */
  const infPath = (name: string) => emu.fs.resolvePath(/[\\/:]/.test(name) ? name : 'C:\\WINDOWS\\INF\\' + name);

  const writeContext = (context: number, handle: number, section: number, line: number): 1 => {
    memory.writeU32(context, handle);
    memory.writeU32(context + CONTEXT_CURRENT, handle);
    memory.writeU32(context + CONTEXT_SECTION, section);
    memory.writeU32(context + CONTEXT_LINE, line);
    return 1;
  };
  const readContext = (context: number) => {
    const handle = memory.readU32(context), inf = getInf(handle), section = memory.readU32(context + CONTEXT_SECTION), index = memory.readU32(context + CONTEXT_LINE);
    const lines = inf?.text.sections[section]?.lines ?? [];
    return { handle, inf, section, index, lines, line: lines[index] as InfLine | undefined };
  };
  /** Find the first line from `start` on that has the key, or any without one */
  const findLine = (handle: number, section: number, start: number, key: string | null, result: number): number => {
    const inf = getInf(handle), lines = inf?.text.sections[section]?.lines ?? [];
    const index = lines.findIndex((line, i) => i >= start && (key === null || expandInf(inf!, InfText.keyOf(line) ?? '').toLowerCase() === key.toLowerCase()));
    return index < 0 ? fail(ERROR_LINE_NOT_FOUND) : writeContext(result, handle, section, index);
  };
  const fieldOf = (inf: OpenInf, line: InfLine, index: number): string | undefined => {
    const text = index ? line.fields[index - 1] : line.key ?? undefined;
    return text === undefined ? undefined : expandInf(inf, text);
  };

  const registerBoth = (name: string, argCount: number, handler: (read: (index: number) => string, wide: boolean) => number | undefined): void => {
    for (const wide of [false, true]) {
      const read = (index: number): string => {
        const address = emu.readArg(index);
        return !address ? '' : wide ? memory.readUTF16String(address) : memory.readCString(address);
      };
      setupapi.register(name + (wide ? 'W' : 'A'), argCount, () => handler(read, wide));
    }
  };
  /** Return a text in a buffer, and in any case how much room it needs, counted in characters with the end */
  const giveText = (text: string, wide: boolean, buffer: number, size: number, required: number): number => {
    const length = (wide ? text.length : encodeMBCS(text).length) + 1;
    if (required) memory.writeU32(required, length);
    if (!buffer) return 1;
    if (length > size) return fail(ERROR_INSUFFICIENT_BUFFER);
    if (wide) memory.writeUTF16String(buffer, text); else memory.writeCString(buffer, text);
    return 1;
  };

  // --- Reading ---

  registerBoth('SetupOpenInfFile', 4, read => { // (name, class, style, errorLine)
    const path = infPath(read(0)), errorLine = emu.readArg(3);
    return withText(path, text => {
      if (errorLine) memory.writeU32(errorLine, 0);
      if (text === null) { emu.lastError = ERROR_FILE_NOT_FOUND; return INVALID_HANDLE_VALUE; }
      return emu.handles.alloc('inf', { text: new InfText(text), folder: path.replace(/\\[^\\]*$/, ''), folders: new Map() } satisfies OpenInf);
    });
  });
  registerBoth('SetupOpenAppendInfFile', 3, read => { // (name, inf, errorLine); no name means the one in LayoutFile
    const inf = getInf(emu.readArg(1));
    if (!inf) return fail(ERROR_INVALID_HANDLE);
    const names = read(0) ? [read(0)] : inf.text.find('Version', 'LayoutFile')?.fields ?? [];
    if (!names.length) return fail(ERROR_FILE_NOT_FOUND);
    return withText(read(0) ? infPath(names[0]) : joinPath(inf.folder, names[0]), text => {
      if (text === null) return fail(ERROR_FILE_NOT_FOUND);
      inf.text.append(text);
      return 1;
    });
  });
  setupapi.register('SetupCloseInfFile', 1, () => { emu.handles.free(emu.readArg(0)); return 0; });
  registerBoth('SetupSetDirectoryId', 3, read => { // (inf, id, folder)
    const inf = getInf(emu.readArg(0)), id = emu.readArg(1) | 0;
    if (!inf) return fail(ERROR_INVALID_HANDLE);
    if (!id) inf.folders.clear(); else if (emu.readArg(2)) inf.folders.set(id, read(2)); else inf.folders.delete(id);
    return 1;
  });
  const sectionIndex = (handle: number, name: string): number =>
    getInf(handle)?.text.sections.findIndex(section => section.name.toLowerCase() === name.toLowerCase()) ?? -1;
  registerBoth('SetupFindFirstLine', 4, read => // (inf, section, key, context)
    findLine(emu.readArg(0), sectionIndex(emu.readArg(0), read(1)), 0, emu.readArg(2) ? read(2) : null, emu.readArg(3)));
  setupapi.register('SetupFindNextLine', 2, () => {
    const { handle, section, index } = readContext(emu.readArg(0));
    return findLine(handle, section, index + 1, null, emu.readArg(1));
  });
  registerBoth('SetupFindNextMatchLine', 3, read => { // (context, key, result)
    const { handle, section, index } = readContext(emu.readArg(0));
    return findLine(handle, section, index + 1, emu.readArg(1) ? read(1) : null, emu.readArg(2));
  });
  registerBoth('SetupGetLineByIndex', 4, read => { // (inf, section, index, context)
    const section = sectionIndex(emu.readArg(0), read(1)), index = emu.readArg(2);
    if (!getInf(emu.readArg(0))?.text.sections[section]?.lines[index]) return fail(ERROR_LINE_NOT_FOUND);
    return writeContext(emu.readArg(3), emu.readArg(0), section, index);
  });
  registerBoth('SetupGetLineCount', 2, read => {
    const section = getInf(emu.readArg(0))?.text.section(read(1));
    if (section) return section.lines.length;
    emu.lastError = ERROR_SECTION_NOT_FOUND;
    return -1;
  });
  registerBoth('SetupGetLineText', 7, (read, wide) => { // (context, inf, section, key, buffer, size, required)
    const context = emu.readArg(0), inf = context ? readContext(context).inf : getInf(emu.readArg(1));
    const line = context ? readContext(context).line : inf?.text.find(read(2), read(3));
    if (!inf || !line) return fail(ERROR_LINE_NOT_FOUND);
    return giveText(line.fields.map(field => expandInf(inf, field)).join(','), wide, emu.readArg(4), emu.readArg(5), emu.readArg(6));
  });
  setupapi.register('SetupGetFieldCount', 1, () => readContext(emu.readArg(0)).line?.fields.length ?? 0);
  registerBoth('SetupGetStringField', 5, (_, wide) => { // (context, index, buffer, size, required)
    const { inf, line } = readContext(emu.readArg(0)), text = inf && line ? fieldOf(inf, line, emu.readArg(1)) : undefined;
    return text === undefined ? fail(ERROR_LINE_NOT_FOUND) : giveText(text, wide, emu.readArg(2), emu.readArg(3), emu.readArg(4));
  });
  setupapi.register('SetupGetIntField', 3, () => { // (context, index, result)
    const { inf, line } = readContext(emu.readArg(0)), text = inf && line ? fieldOf(inf, line, emu.readArg(1)) : undefined;
    if (text === undefined) return fail(ERROR_LINE_NOT_FOUND);
    memory.writeU32(emu.readArg(2), infNumber(text) >>> 0);
    return 1;
  });

  // --- Installing ---

  const copy = (files: FileCopy[]): number | undefined => {
    if (!files.length) return 1;
    const complete = emu.suspendCall();
    void copyFiles(emu, files).then(done => complete(() => done ? 1 : fail(ERROR_FILE_NOT_FOUND)));
    return undefined;
  };
  // (owner, inf, section, flags, relativeKey, sourceRoot, copyFlags, callback, context, deviceSet, device)
  registerBoth('SetupInstallFromInfSection', 11, read => {
    const inf = getInf(emu.readArg(1)), section = read(2), flags = emu.readArg(3);
    if (!inf) return fail(ERROR_INVALID_HANDLE);
    if (!inf.text.section(section)) return fail(ERROR_SECTION_NOT_FOUND);
    if (flags & SPINST_REGISTRY) changeRegistry(emu, inf, section, emu.readArg(4));
    if (!(flags & SPINST_FILES)) return 1;
    for (const path of filesToDelete(inf, section)) emu.fs.deleteFile(emu.fs.resolvePath(path));
    return copy(filesToCopy(inf, section, read(5)));
  });
  // (inf, layoutInf, queue, section, sourceRoot, copyFlags)
  registerBoth('SetupInstallFilesFromInfSection', 6, read => {
    const inf = getInf(emu.readArg(0)), queue = emu.handles.get<FileQueue>(emu.readArg(2));
    if (!inf || !queue) return fail(ERROR_INVALID_HANDLE);
    queue.copies.push(...filesToCopy(inf, read(3), read(4)));
    return 1;
  });
  setupapi.register('SetupOpenFileQueue', 0, () => emu.handles.alloc('fileQueue', { copies: [] } satisfies FileQueue));
  setupapi.register('SetupCloseFileQueue', 1, () => { emu.handles.free(emu.readArg(0)); return 1; });
  // (queue, sourceRoot, sourcePath, sourceName, description, tagFile, targetFolder, targetName, style)
  registerBoth('SetupQueueCopy', 9, read => {
    const queue = emu.handles.get<FileQueue>(emu.readArg(0));
    if (!queue) return fail(ERROR_INVALID_HANDLE);
    queue.copies.push({ source: joinPath(read(1), read(2), read(3)), target: joinPath(read(6), read(7) || read(3)) });
    return 1;
  });
  registerBoth('SetupCommitFileQueue', 4, () => { // (owner, queue, callback, context)
    const queue = emu.handles.get<FileQueue>(emu.readArg(1));
    return queue ? copy(queue.copies.splice(0)) : fail(ERROR_INVALID_HANDLE);
  });
  const newCallbackContext = () => emu.handles.alloc('queueCallback', {});
  setupapi.register('SetupInitDefaultQueueCallback', 1, newCallbackContext);
  setupapi.register('SetupInitDefaultQueueCallbackEx', 5, newCallbackContext);
  setupapi.register('SetupTermDefaultQueueCallback', 1, () => { emu.handles.free(emu.readArg(0)); return 0; });
  registerBoth('SetupDefaultQueueCallback', 4, () => FILEOP_DOIT);
}
