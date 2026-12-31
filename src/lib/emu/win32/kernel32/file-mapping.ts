import type { Emulator } from '../../emulator';
import type { OpenFile } from '../../file-manager';
import { ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_INVALID_ADDRESS, ERROR_INVALID_HANDLE } from '../types';

const DEFAULT_SIZE = 0x10000;

interface FileMapping { addr: number; size: number; name: string; file: OpenFile | null } // file: only when views change it

const PAGE_READWRITE = 0x04, PAGE_EXECUTE_READWRITE = 0x40, PROTECTION = 0xFF;

/** Write what a program changed in its views of a file back to the file */
function saveMapping(emu: Emulator, { addr, size, file }: FileMapping): void {
  if (!file) return;
  const now = emu.memory.slice(addr, size), before = file.data;
  if (before && before.length >= size && now.every((byte, i) => byte === before[i])) return;
  const data = new Uint8Array(Math.max(size, file.size));
  if (before) data.set(before.subarray(0, data.length));
  data.set(now);
  file.data = data;
  file.size = data.length;
  file.modified = true;
  emu.fs.persistOnClose(file);
}

/** Save the files a program leaves open when it ends */
export function saveOpenFiles(emu: Emulator): void {
  for (const [, mapping] of emu.handles.findByType<FileMapping>('fileMapping')) saveMapping(emu, mapping);
  for (const [, file] of emu.handles.findByType<OpenFile>('file')) emu.fs.persistOnClose(file);
}

export function registerFileMapping(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  const named = new Map<string, FileMapping>();
  const writable = new Set<FileMapping>(); // a view outlives the handles of its mapping and file

  /** Memory that another program shares under this name */
  const fromOthers = (name: string): FileMapping | undefined => {
    const section = name ? emu.session.section(name) : undefined;
    if (!section) return undefined;
    const size = section.data.length, mapping: FileMapping = { addr: emu.allocVirtual(0, size), size, name, file: null };
    emu.session.mapSection(emu, name, mapping.addr, size);
    named.set(name, mapping);
    return mapping;
  };

  const readName = (address: number, wide: boolean): string =>
    (!address ? '' : wide ? emu.memory.readUTF16String(address) : emu.memory.readCString(address));

  // CreateFileMapping(hFile, attributes, protect, sizeHigh, sizeLow, name)
  const createFileMapping = (wide: boolean) => (): number => {
    const name = readName(emu.readArg(5), wide);
    const existing = named.get(name) ?? fromOthers(name);
    emu.lastError = existing ? ERROR_ALREADY_EXISTS : 0;
    if (existing) return emu.handles.alloc('fileMapping', existing);

    const file = emu.handles.get<OpenFile>(emu.readArg(0)), protection = emu.readArg(2) & PROTECTION;
    const writes = protection === PAGE_READWRITE || protection === PAGE_EXECUTE_READWRITE;
    const size = emu.readArg(4) || file?.data?.length || file?.size || DEFAULT_SIZE;
    const mapping: FileMapping = { addr: emu.allocVirtual(0, size), size, name, file: writes ? file : null };
    if (file?.data) emu.memory.copyFrom(mapping.addr, file.data.subarray(0, size));
    if (name) { named.set(name, mapping); emu.session.mapSection(emu, name, mapping.addr, size); }
    if (mapping.file) writable.add(mapping);
    return emu.handles.alloc('fileMapping', mapping);
  };
  kernel32.register('CreateFileMappingA', 6, createFileMapping(false));
  kernel32.register('CreateFileMappingW', 6, createFileMapping(true));

  // OpenFileMapping(access, inherit, name)
  const openFileMapping = (wide: boolean) => (): number => {
    const name = readName(emu.readArg(2), wide), mapping = named.get(name) ?? fromOthers(name);
    emu.lastError = mapping ? 0 : ERROR_FILE_NOT_FOUND;
    return mapping ? emu.handles.alloc('fileMapping', mapping) : 0;
  };
  kernel32.register('OpenFileMappingA', 3, openFileMapping(false));
  kernel32.register('OpenFileMappingW', 3, openFileMapping(true));

  const mapView = (preferred: number): number => {
    const mapping = emu.handles.get<FileMapping>(emu.readArg(0));
    if (!mapping?.addr) { emu.lastError = ERROR_INVALID_HANDLE; return 0; }
    const address = mapping.addr + emu.readArg(3);
    if (preferred && preferred !== address) { emu.lastError = ERROR_INVALID_ADDRESS; return 0; }
    return address;
  };
  // MapViewOfFile(mapping, access, offsetHigh, offsetLow, size)
  kernel32.register('MapViewOfFile', 5, () => mapView(0));
  // MapViewOfFileEx(mapping, access, offsetHigh, offsetLow, size, address): a mapping has one address,
  // so a view asked for elsewhere fails, as it does where the address range is taken
  kernel32.register('MapViewOfFileEx', 6, () => mapView(emu.readArg(5)));

  // UnmapViewOfFile(address), FlushViewOfFile(address, size)
  const saveView = (): number => {
    const address = emu.readArg(0);
    for (const mapping of writable) if (address >= mapping.addr && address < mapping.addr + mapping.size) saveMapping(emu, mapping);
    return 1;
  };
  kernel32.register('UnmapViewOfFile', 1, saveView);
  kernel32.register('FlushViewOfFile', 2, saveView);
}
