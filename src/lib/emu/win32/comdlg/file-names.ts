import type { Emulator } from '../../emulator';
import { encodeMBCS } from '../../memory';
import { pickFile } from '../file-picker';
import { CDERR_INITIALIZATION, CDERR_STRUCTSIZE, dialogError, FNERR_BUFFERTOOSMALL } from './common';

const FILE_ATTRIBUTE_DIRECTORY = 0x10, INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF;
const isDirectory = (attributes = INVALID_FILE_ATTRIBUTES): boolean => attributes >>> 0 !== INVALID_FILE_ATTRIBUTES && !!(attributes & FILE_ATTRIBUTE_DIRECTORY);

const OFN_READONLY = 1, OFN_OVERWRITEPROMPT = 2, OFN_HIDEREADONLY = 4, OFN_NOCHANGEDIR = 8, OFN_ALLOWMULTISELECT = 0x200, OFN_EXTENSIONDIFFERENT = 0x400;
const OFN_FILEMUSTEXIST = 0x1000, OFN_CREATEPROMPT = 0x2000, OFN_EXPLORER = 0x80000;
/** Extensions longer than this are not added to names */
const MAX_EXTENSION = 3;

/** Where the members of OPENFILENAME are */
const PLACES = {
  win32: { sizes: [76, 88], filter: 12, customFilter: 16, filterIndex: 24, file: 28, maxFile: 32, fileTitle: 36, maxFileTitle: 40, initialDir: 44, title: 48, flags: 52, fileOffset: 56, extensionOffset: 58, extension: 60 },
  win16: { sizes: [72], filter: 8, customFilter: 12, filterIndex: 20, file: 24, maxFile: 28, fileTitle: 32, maxFileTitle: 36, initialDir: 40, title: 44, flags: 48, fileOffset: 52, extensionOffset: 54, extension: 56 },
};

/** GetOpenFileName and GetSaveFileName */
export function chooseFileName(emu: Emulator, at: number, kind: 'A' | 'W' | 'win16', save: boolean): number | undefined {
  const { memory } = emu, is16Bit = kind === 'win16', wide = kind === 'W', places = is16Bit ? PLACES.win16 : PLACES.win32;
  if (!at) return dialogError(emu, CDERR_INITIALIZATION);
  if (!places.sizes.includes(memory.readU32(at))) return dialogError(emu, CDERR_STRUCTSIZE);
  dialogError(emu, 0);
  const member = (offset: number) => memory.readU32(at + offset);
  const pointer = (offset: number) => (is16Bit ? emu.resolveFarPtr(member(offset)) : member(offset));
  const readAt = (address: number) => (!address ? '' : wide ? memory.readUTF16String(address) : memory.readCString(address));
  const bytesOf = (text: string) => (wide ? text.length * 2 : encodeMBCS(text).length);
  /** Strings one behind the other, up to an empty one, as pairs of name and pattern */
  const readList = (address: number): string[] => {
    const strings: string[] = [];
    for (let from = address, text; from && (text = readAt(from)); from += bytesOf(text) + (wide ? 2 : 1)) strings.push(text);
    return strings;
  };

  const flags = member(places.flags), file = pointer(places.file), room = member(places.maxFile), given = readAt(file);
  const custom = readList(pointer(places.customFilter)), filters = readList(pointer(places.filter));
  // The filter of the user comes first and has the number 0
  const filterIndex = member(places.filterIndex), ownFilter = custom.length > 1 && custom[1] ? custom.slice(0, 2) : [];
  const slash = given.lastIndexOf('\\'), isFolder = (path: string) => /^[A-Z]:\\$/i.test(emu.resolvePath(path)) || isDirectory(emu.fs.getFileAttributes(emu.resolvePath(path), emu.additionalFiles));
  // One that does not exist is ignored
  const folder = [readAt(pointer(places.initialDir)), slash >= 0 ? given.slice(0, slash + 1) : ''].find(path => path && isFolder(path));
  const extensionAt = pointer(places.extension), extension = extensionAt ? readAt(extensionAt).replace(/^\./, '').slice(0, MAX_EXTENSION) : undefined;

  const write = (address: number, size: number, parts: string[], end: boolean): boolean => {
    if (!address || !size) return true;
    const text = parts.join('\0') + (end ? '\0' : ''), length = wide ? text.length : encodeMBCS(text).length;
    if (length >= size) return false;
    if (wide) memory.writeUTF16String(address, text);
    else { memory.copyFrom(address, encodeMBCS(text)); memory.writeU8(address + length, 0); }
    return true;
  };
  const complete = emu.onShowCommonDialog ? emu.suspendCall(true) : null;
  if (!complete) return 0;
  pickFile(emu, {
    save, title: readAt(pointer(places.title)) || undefined, filter: [...ownFilter, ...filters].join('|') || undefined,
    filterIndex: ownFilter.length ? filterIndex : Math.max(0, filterIndex - 1),
    initialDir: folder ? emu.resolvePath(folder) : undefined, defaultName: given.slice(slash + 1) || undefined, extension,
    multiple: !save && !!(flags & OFN_ALLOWMULTISELECT), mustExist: !!(flags & OFN_FILEMUSTEXIST), createPrompt: !!(flags & OFN_CREATEPROMPT), overwritePrompt: !!(flags & OFN_OVERWRITEPROMPT),
    readOnly: save || flags & OFN_HIDEREADONLY ? undefined : !!(flags & OFN_READONLY),
  }, (path, choice) => complete(() => {
    if (!path || !choice) return 0;
    const paths = [path, ...(choice.others ?? []).map(other => other.path)].map(name => (is16Bit ? emu.shortPath(name) : name));
    const [first] = paths, nameAt = first.lastIndexOf('\\') + 1, name = first.slice(nameAt), dot = name.lastIndexOf('.');
    const directory = first.slice(0, nameAt > 3 ? nameAt - 1 : nameAt), names = paths.map(other => other.slice(other.lastIndexOf('\\') + 1));
    const parts = paths.length === 1 ? [first] : flags & OFN_EXPLORER ? [directory, ...names] : [[directory, ...names].join(' ')];
    if (!write(file, room, parts, parts.length > 1)) {
      memory.writeU16(file, bytesOf(parts.join('\0')) / (wide ? 2 : 1) + 2);
      return dialogError(emu, FNERR_BUFFERTOOSMALL);
    }
    write(pointer(places.fileTitle), member(places.maxFileTitle), [paths.length === 1 ? name : ''], false);
    memory.writeU16(at + places.fileOffset, paths.length === 1 ? nameAt : directory.length + 1);
    memory.writeU16(at + places.extensionOffset, paths.length === 1 && dot >= 0 ? nameAt + dot + 1 : 0);
    memory.writeU32(at + places.filterIndex, (choice.filterIndex ?? 0) + (ownFilter.length ? 0 : 1));
    const different = extension !== undefined && name.slice(dot + 1).toLowerCase() !== extension.toLowerCase();
    memory.writeU32(at + places.flags, (flags & ~(OFN_READONLY | OFN_EXTENSIONDIFFERENT) | (choice.readOnly ? OFN_READONLY : 0) | (different ? OFN_EXTENSIONDIFFERENT : 0)) >>> 0);
    if (!(flags & OFN_NOCHANGEDIR)) {
      const drive = path[0].toUpperCase();
      emu.currentDrive = drive;
      emu.currentDirs.set(drive, path.slice(0, Math.max(3, path.lastIndexOf('\\'))));
    }
    return 1;
  }));
  return undefined;
}

/** GetFileTitle: 0, the size that is needed, or a negative number */
export function fileTitle(emu: Emulator, path: string, buffer: number, size: number, wide: boolean): number {
  const title = path.replace(/^.*[\\/:]/, '');
  if (!title || /[*?]/.test(title)) return 0xFFFFFFFF;
  const bytes = wide ? null : encodeMBCS(title), needed = (bytes?.length ?? title.length) + 1;
  if (!buffer || size < needed) return needed;
  if (bytes) {
    emu.memory.copyFrom(buffer, bytes);
    emu.memory.writeU8(buffer + bytes.length, 0);
  } else emu.memory.writeUTF16String(buffer, title);
  return 0;
}
