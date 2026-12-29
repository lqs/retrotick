import type { Emulator } from '../../emulator';
import type { OpenFile } from '../../file-manager';
import { ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_INVALID_ADDRESS, ERROR_INVALID_HANDLE } from '../types';

const DEFAULT_SIZE = 0x10000;

interface FileMapping { addr: number; size: number; name: string }

export function registerFileMapping(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  const named = new Map<string, FileMapping>();

  const readName = (address: number, wide: boolean): string =>
    (!address ? '' : wide ? emu.memory.readUTF16String(address) : emu.memory.readCString(address));

  // CreateFileMapping(hFile, attributes, protect, sizeHigh, sizeLow, name)
  const createFileMapping = (wide: boolean) => (): number => {
    const name = readName(emu.readArg(5), wide);
    const existing = named.get(name);
    emu.lastError = existing ? ERROR_ALREADY_EXISTS : 0;
    if (existing) return emu.handles.alloc('fileMapping', existing);

    const file = emu.handles.get<OpenFile>(emu.readArg(0));
    const size = emu.readArg(4) || file?.data?.length || file?.size || DEFAULT_SIZE;
    const mapping: FileMapping = { addr: emu.allocVirtual(0, size), size, name };
    if (file?.data) emu.memory.copyFrom(mapping.addr, file.data.subarray(0, size));
    if (name) named.set(name, mapping);
    return emu.handles.alloc('fileMapping', mapping);
  };
  kernel32.register('CreateFileMappingA', 6, createFileMapping(false));
  kernel32.register('CreateFileMappingW', 6, createFileMapping(true));

  // OpenFileMapping(access, inherit, name)
  const openFileMapping = (wide: boolean) => (): number => {
    const mapping = named.get(readName(emu.readArg(2), wide));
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
  kernel32.register('UnmapViewOfFile', 1, () => 1);
}
