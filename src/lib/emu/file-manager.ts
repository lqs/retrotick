/**
 * FileManager — pluggable virtual file system for the x86 emulator.
 *
 * Drive mapping:
 *   C:\ = system DLLs (additionalFiles on Emulator, read-only from FileManager's perspective)
 *   D:\ = desktop files (IndexedDB-backed via callbacks)
 *   Folders of C:\ that are not the system's are those of D:\, so that what a program
 *   installs in C:\GAMES appears on the desktop
 *   Z:\ = browser file picker (external files)
 *   C:\TEMP, C:\WINDOWS\TEMP = temporary files, in memory only (kept with the external files)
 */

import { longPath, matchesPattern } from './short-names';
import { fetchSystemFile, findSystemFile } from './system-files';
import { FILE_ATTRIBUTE_DIRECTORY } from './win32/types';

// ---- Public types ----

export interface FileInfo {
  name: string;
  size: number;
  source: 'virtual' | 'additional' | 'external' | 'system';
}

export interface DirEntry {
  name: string;
  size: number;
  isDir: boolean;
  /** Drive letter (uppercase, e.g. 'C') — set by getVirtualDirListing */
  drive?: string;
}

export interface OpenFile {
  path: string;          // resolved uppercase path
  access: number;        // GENERIC_READ / GENERIC_WRITE
  pos: number;           // current file pointer
  data: Uint8Array | null; // null = not yet loaded from IndexedDB
  size: number;          // known size
  modified: boolean;     // written to?
}

// ---- Interface ----

export interface FileManager {
  /** Virtual files visible in D:\ (IndexedDB-backed metadata) */
  virtualFiles: { name: string; size: number }[];
  /** In-memory cache of virtual file contents (uppercase key) so the
   *  synchronous DOS file APIs can satisfy reads without re-fetching. */
  virtualFileCache: Map<string, ArrayBuffer>;
  /** Files from the browser's file picker (Z:\) and unsaved ones, by path in capitals.
   *  A folder made in an unsaved place is an entry ending in a backslash. */
  externalFiles: Map<string, { data: Uint8Array; name: string }>;
  /** Current drive letter (uppercase, e.g. 'D') */
  currentDrive: string;
  /** Per-drive current directory (drive letter → path, e.g. 'D' → 'D:\') */
  currentDirs: Map<string, string>;

  // ---- Callbacks (set by UI layer) ----
  onFileRequest?: (fileName: string) => Promise<ArrayBuffer | null>;
  onFileSave?: (fileName: string, data: ArrayBuffer) => void;
  onFileDelete?: (fileName: string) => void;
  onFileSaveExternal?: (name: string, data: ArrayBuffer) => void;

  /** Store a file that was written to; called when its handle is closed and when it is flushed */
  persistOnClose(file: OpenFile): void;

  // ---- Path operations ----
  resolvePath(input: string): string;
  normalizePath(path: string): string;

  /** Look up a file by resolved path. additionalFiles is passed for C:\ lookups. */
  findFile(resolved: string, additionalFiles: Map<string, ArrayBuffer>): FileInfo | null;

  /** Async fetch file data. */
  fetchFileData(file: FileInfo, additionalFiles: Map<string, ArrayBuffer>, resolvedPath?: string): Promise<ArrayBuffer | null>;

  /** What fetchFileData would give, when it is in memory already */
  loadedData(file: FileInfo, additionalFiles: Map<string, ArrayBuffer>, resolvedPath: string): Uint8Array | null;

  /** Get WIN32 file attributes for a path. */
  getFileAttributes(pathStr: string, additionalFiles: Map<string, ArrayBuffer>): number;

  /** Get directory listing matching a glob pattern. */
  getVirtualDirListing(pattern: string, additionalFiles: Map<string, ArrayBuffer>): DirEntry[];

  // ---- File system mutations ----
  /** Create a file without contents; false where nothing can be written. */
  createEmptyFile(resolved: string): boolean;
  deleteFile(resolved: string): boolean;
  createDirectory(resolved: string): boolean;
  removeDirectory(resolved: string): boolean;

  /** Write a whole file, wherever files can be written; false for other places */
  writeFile(resolved: string, data: Uint8Array): boolean;

  /** Save a file to D:\ (updates virtualFiles + triggers onFileSave). */
  saveVirtualFile(storeName: string, data: Uint8Array): void;
  /** The name under which a new file with this path is stored */
  storeNameOf(resolved: string): string;

  /** Remove a file from D:\ virtualFiles and trigger onFileDelete. */
  removeVirtualFile(srcRelPath: string, srcName: string): void;

  // ---- Helpers ----
  vfToRelPath(name: string): string;
  vfIsFolder(name: string): boolean;
}

// ---- Constants ----

const FILE_ATTRIBUTE_ARCHIVE = 0x20;
const INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF;

const KNOWN_DIRS = new Set([
  'C:\\', 'C:\\WINDOWS', 'C:\\WINDOWS\\SYSTEM32', 'C:\\WINDOWS\\SYSTEM',
  'C:\\WINDOWS\\FONTS', 'C:\\WINDOWS\\TEMP', 'C:\\TEMP',
  'C:\\PROGRAM FILES', 'C:\\PROGRAM FILES\\COMMON FILES',
  'D:\\',
]);

/** Synthetic files that exist on C:\ for directory listings. Map<dir, files[]> */
const KNOWN_FILES = new Map<string, { name: string; size: number }[]>([
  ['C:\\', [
    { name: 'AUTOEXEC.BAT', size: 128 },
    { name: 'CONFIG.SYS', size: 64 },
    { name: 'COMMAND.COM', size: 54619 },
    { name: 'IO.SYS', size: 40566 },
    { name: 'MSDOS.SYS', size: 9 },
    { name: 'CWSDPMI.EXE', size: 21325 },
  ]],
  ['C:\\WINDOWS', [
    { name: 'WIN.INI', size: 3456 },
    { name: 'SYSTEM.INI', size: 1024 },
    { name: 'PROGMAN.INI', size: 512 },
    { name: 'CONTROL.INI', size: 256 },
    { name: 'WINFILE.INI', size: 128 },
  ]],
  ['C:\\WINDOWS\\SYSTEM', [
    { name: 'GDI.EXE', size: 81920 },
    { name: 'USER.EXE', size: 135168 },
    { name: 'KRNL386.EXE', size: 59904 },
    { name: 'SHELL.DLL', size: 32768 },
    { name: 'COMMDLG.DLL', size: 49152 },
  ]],
]);

/** Where what is written lasts as long as the program and those it starts */
const UNSAVED_DIRS = ['C:\\TEMP\\', 'C:\\WINDOWS\\'];
/** The same goes for what is directly in C:\, but its other folders are kept; their paths need the last backslash here */
const ROOT_FILE = /^C:\\[^\\]+$/;

/** Whether files at this path (uppercase) are kept in `externalFiles` */
export function isMemoryPath(upper: string): boolean {
  return upper.startsWith('Z:\\') || UNSAVED_DIRS.some(dir => upper.startsWith(dir)) || ROOT_FILE.test(upper);
}

const SYSTEM_DIRS = /^C:\\(WINDOWS|TEMP)\\/i;

/** The same path on D:\ when files there are stored with those of the desktop; otherwise the path itself */
export function storedPath(path: string): string {
  return /^C:\\[^\\]+\\[^\\]/i.test(path) && !SYSTEM_DIRS.test(path) ? 'D' + path.substring(1) : path;
}

/** Like storedPath, for a path known to be a directory */
function storedDir(path: string): string {
  return storedPath(path.endsWith('\\') ? path + '.' : path + '\\.').slice(0, path.length);
}

// ---- Default implementation ----

export class DefaultFileManager implements FileManager {
  virtualFiles: { name: string; size: number }[] = [];
  externalFiles = new Map<string, { data: Uint8Array; name: string }>();
  /** In-memory cache for virtual file data (key = store name uppercase) */
  virtualFileCache = new Map<string, ArrayBuffer>();
  currentDrive = 'D';
  currentDirs = new Map<string, string>([['C', 'C:\\WINDOWS\\SYSTEM32'], ['D', 'D:\\']]);

  onFileRequest?: (fileName: string) => Promise<ArrayBuffer | null>;
  onFileSave?: (fileName: string, data: ArrayBuffer) => void;
  onFileDelete?: (fileName: string) => void;
  onFileSaveExternal?: (name: string, data: ArrayBuffer) => void;

  persistOnClose(file: OpenFile): void {
    const path = storedPath(file.path);
    // If file was modified and on D:\, update in-memory cache and save via callback
    if (file.modified && file.data && path.startsWith('D:\\')) {
      const relPath = path.substring(3);
      const vf = this.virtualFiles.find(f => this.vfToRelPath(f.name) === relPath);
      const name = vf ? vf.name : relPath.replace(/\\/g, '/');
      // Trim data to actual file size (buffer may be over-allocated by _lwrite)
      const actualSize = Math.min(file.size, file.data.byteLength);
      const ab = file.data.buffer.slice(file.data.byteOffset, file.data.byteOffset + actualSize) as ArrayBuffer;
      if (vf) {
        vf.size = actualSize;
      } else {
        // New file — add to virtualFiles so it's visible immediately
        this.virtualFiles.push({ name, size: actualSize });
      }
      this.virtualFileCache.set(name.toUpperCase(), ab);
      if (this.onFileSave) this.onFileSave(name, ab);
    }

    // If file was modified and is kept in memory, update externalFiles; Z:\ also triggers a browser download
    if (file.modified && file.data && isMemoryPath(file.path)) {
      const ext = this.externalFiles.get(file.path);
      const name = ext ? ext.name : file.path.substring(file.path.lastIndexOf('\\') + 1);
      const data = file.data.slice(0, Math.min(file.size, file.data.byteLength));
      this.externalFiles.set(file.path, { data, name });
      if (this.onFileSaveExternal && file.path.startsWith('Z:\\')) {
        this.onFileSaveExternal(name, data.slice().buffer);
      }
    }
    file.modified = false;
  }

  // ---- Path operations ----

  normalizePath(path: string): string {
    const drive = path.substring(0, 2);
    const rest = path.substring(2);
    const parts = rest.split('\\').filter(Boolean);
    const result: string[] = [];
    for (const part of parts) {
      if (part === '.') continue;
      if (part === '..') { if (result.length > 0) result.pop(); }
      else result.push(part);
    }
    return drive + '\\' + result.join('\\');
  }

  resolvePath(input: string): string {
    let p = input.replace(/\//g, '\\');
    p = p.replace(/(?!^)\\\\+/g, '\\');
    let resolved: string;
    if (/^[A-Za-z]:\\/.test(p)) {
      resolved = p;
    } else if (/^[A-Za-z]:$/.test(p)) {
      const drive = p[0].toUpperCase();
      resolved = this.currentDirs.get(drive) || (drive + ':\\');
    } else if (/^[A-Za-z]:/.test(p) && p[2] !== '\\') {
      const drive = p[0].toUpperCase();
      const rel = p.substring(2);
      const base = this.currentDirs.get(drive) || (drive + ':\\');
      resolved = base.endsWith('\\') ? base + rel : base + '\\' + rel;
    } else if (p.startsWith('\\')) {
      resolved = this.currentDrive + ':' + p;
    } else {
      const base = this.currentDirs.get(this.currentDrive) || (this.currentDrive + ':\\');
      resolved = base.endsWith('\\') ? base + p : base + '\\' + p;
    }
    // Spaces and dots at the end of a name do not count
    if (/[ .]$/.test(resolved) && !/[*?]/.test(resolved) && !/(^|\\)\.{1,2}$/.test(resolved)) resolved = resolved.replace(/(?<=[^\\:])[ .]+$/, '');
    if (resolved.includes('\\.') || resolved.includes('..')) {
      resolved = this.normalizePath(resolved);
    }
    return longPath(this, resolved);
  }

  // ---- Helpers ----

  vfToRelPath(name: string): string {
    let p = name.replace(/\//g, '\\').toUpperCase();
    if (p.endsWith('\\')) p = p.slice(0, -1);
    return p;
  }

  vfIsFolder(name: string): boolean {
    return name.endsWith('/');
  }

  // ---- File lookup ----

  findFile(resolved: string, additionalFiles: Map<string, ArrayBuffer>): FileInfo | null {
    let upper = resolved.toUpperCase();
    if (isMemoryPath(upper)) {
      const ext = this.externalFiles.get(upper);
      if (ext) return { name: ext.name, size: ext.data.length, source: 'external' };
    }
    // Exact full-path match against additionalFiles works for any drive path
    // (e.g. an exe at C:\ loading its bundled relative assets from C:\assets\...)
    for (const [name, data] of additionalFiles) {
      const nameNorm = name.toUpperCase().replace(/\//g, '\\');
      if (nameNorm === upper) return { name, size: data.byteLength, source: 'additional' };
    }
    upper = storedPath(upper);
    if (upper.startsWith('D:\\')) {
      const relPath = upper.substring(3);
      if (relPath) {
        // additionalFiles (bundled with exe) take precedence over user's stored files
        let sub = relPath;
        while (sub) {
          for (const [name, data] of additionalFiles) {
            const nameNorm = name.toUpperCase().replace(/\//g, '\\');
            if (nameNorm === sub) return { name, size: data.byteLength, source: 'additional' };
          }
          const idx = sub.indexOf('\\');
          if (idx < 0) break;
          sub = sub.substring(idx + 1);
        }
        // Fall back to user's IndexedDB-stored files
        for (const vf of this.virtualFiles) {
          if (this.vfIsFolder(vf.name)) continue;
          if (this.vfToRelPath(vf.name) === relPath) {
            return { name: vf.name, size: vf.size, source: 'virtual' };
          }
        }
      }
    }
    const system = findSystemFile(upper);
    if (system) return { name: system.path, size: system.size, source: 'system' };
    for (const prefix of ['C:\\WINDOWS\\SYSTEM32\\', 'C:\\WINDOWS\\']) {
      if (upper.startsWith(prefix)) {
        const subPath = upper.substring(prefix.length);
        if (subPath) {
          const baseName = subPath.includes('\\') ? subPath.substring(subPath.lastIndexOf('\\') + 1) : subPath;
          for (const [name, data] of additionalFiles) {
            const nameNorm = name.toUpperCase().replace(/\//g, '\\');
            const nameBase = nameNorm.includes('\\') ? nameNorm.substring(nameNorm.lastIndexOf('\\') + 1) : nameNorm;
            if (nameNorm === subPath || nameBase === baseName) return { name, size: data.byteLength, source: 'additional' };
          }
        }
      }
    }
    return null;
  }

  fetchFileData(file: FileInfo, additionalFiles: Map<string, ArrayBuffer>, resolvedPath?: string): Promise<ArrayBuffer | null> {
    if (file.source === 'additional') {
      const data = additionalFiles.get(file.name);
      return Promise.resolve(data ?? null);
    }
    if (file.source === 'external' && resolvedPath) {
      const ext = this.externalFiles.get(resolvedPath.toUpperCase());
      if (ext) return Promise.resolve(ext.data.buffer.slice(ext.data.byteOffset, ext.data.byteOffset + ext.data.byteLength) as ArrayBuffer);
    }
    if (file.source === 'system') return fetchSystemFile(file.name);
    // Check in-memory cache first
    const cached = this.virtualFileCache.get(file.name.toUpperCase());
    if (cached) return Promise.resolve(cached);
    if (this.onFileRequest) {
      return this.onFileRequest(file.name).then(buf => {
        if (buf) this.virtualFileCache.set(file.name.toUpperCase(), buf);
        return buf;
      });
    }
    return Promise.resolve(null);
  }

  loadedData(file: FileInfo, additionalFiles: Map<string, ArrayBuffer>, resolvedPath: string): Uint8Array | null {
    if (file.source === 'external') return this.externalFiles.get(resolvedPath.toUpperCase())?.data ?? null;
    const data = file.source === 'additional' ? additionalFiles.get(file.name) : this.virtualFileCache.get(file.name.toUpperCase());
    return data ? new Uint8Array(data) : null;
  }

  // ---- File attributes ----

  /** Whether a folder of the desktop has this path (uppercase), on D:\ or on C:\ */
  private isStoredFolder(path: string): boolean {
    const stored = storedDir(path);
    if (!stored.startsWith('D:\\') || stored.length <= 3) return false;
    const prefix = stored.substring(3).replace(/\\/g, '/') + '/';
    return this.virtualFiles.some(f => f.name.toUpperCase().startsWith(prefix));
  }

  getFileAttributes(pathStr: string, additionalFiles: Map<string, ArrayBuffer>): number {
    let resolved = this.resolvePath(pathStr).toUpperCase();
    if (resolved.length > 3 && resolved.endsWith('\\')) resolved = resolved.slice(0, -1);
    if (/^[A-Z]:\\?$/.test(resolved)) return FILE_ATTRIBUTE_DIRECTORY;
    if (KNOWN_DIRS.has(resolved) || this.externalFiles.has(resolved + '\\')) return FILE_ATTRIBUTE_DIRECTORY;
    if (this.isStoredFolder(resolved)) return FILE_ATTRIBUTE_DIRECTORY;
    resolved = storedPath(resolved);
    // Check synthetic files in KNOWN_FILES
    if (resolved.startsWith('C:\\')) {
      const lastBS = resolved.lastIndexOf('\\');
      const dir = resolved.substring(0, lastBS);
      const fname = resolved.substring(lastBS + 1);
      const knownFiles = KNOWN_FILES.get(dir);
      if (knownFiles && knownFiles.some(f => f.name.toUpperCase() === fname)) {
        return FILE_ATTRIBUTE_ARCHIVE;
      }
    }
    if (isMemoryPath(resolved)) {
      if (this.externalFiles.has(resolved)) return FILE_ATTRIBUTE_ARCHIVE;
    }
    if (resolved.startsWith('D:\\')) {
      const relPath = resolved.substring(3);
      if (relPath) {
        // Check additionalFiles first (same as findFile)
        let sub = relPath;
        while (sub) {
          for (const [name] of additionalFiles) {
            if (name.toUpperCase().replace(/\//g, '\\') === sub) return FILE_ATTRIBUTE_ARCHIVE;
          }
          const idx = sub.indexOf('\\');
          if (idx < 0) break;
          sub = sub.substring(idx + 1);
        }
        for (const vf of this.virtualFiles) {
          if (this.vfIsFolder(vf.name)) continue;
          if (this.vfToRelPath(vf.name) === relPath) return FILE_ATTRIBUTE_ARCHIVE;
        }
      }
    }
    for (const prefix of ['C:\\WINDOWS\\SYSTEM32\\', 'C:\\WINDOWS\\']) {
      if (resolved.startsWith(prefix)) {
        const baseName = resolved.substring(prefix.length);
        if (baseName && !baseName.includes('\\')) {
          for (const [name] of additionalFiles) {
            if (name.toUpperCase() === baseName) return FILE_ATTRIBUTE_ARCHIVE;
          }
        }
      }
    }
    return INVALID_FILE_ATTRIBUTES;
  }

  // ---- Directory listing ----

  getVirtualDirListing(pattern: string, additionalFiles: Map<string, ArrayBuffer>): DirEntry[] {
    const resolved = this.resolvePath(pattern).toUpperCase();
    const lastSlash = resolved.lastIndexOf('\\');
    const dirPart = lastSlash >= 0 ? resolved.substring(0, lastSlash + 1) : '';
    const filePat = lastSlash >= 0 ? resolved.substring(lastSlash + 1) : resolved;

    const results: DirEntry[] = [];

    // Files from the browser file picker, and temporary files
    if (isMemoryPath(dirPart) || dirPart === 'C:\\') {
      for (const [key, ext] of this.externalFiles) {
        const isDir = key.endsWith('\\');
        const keyDir = key.substring(0, key.lastIndexOf('\\', key.length - (isDir ? 2 : 1)) + 1);
        if (keyDir !== dirPart) continue;
        const fileName = ext.name;
        if (matchesPattern(fileName, filePat)) {
          results.push({ name: fileName, size: ext.data.length, isDir });
        }
      }
    }

    const isRootC = dirPart === 'C:\\';
    const storedDirPart = isRootC ? 'D:\\' : storedDir(dirPart);
    if (storedDirPart.startsWith('D:\\')) {
      const dirRel = storedDirPart.substring(3);
      const storePrefix = dirRel.replace(/\\/g, '/');

      const seen = new Set<string>();
      for (const vf of this.virtualFiles) {
        const nameUpper = vf.name.toUpperCase();
        const nameSlash = nameUpper.replace(/\\/g, '/');
        if (!nameSlash.startsWith(storePrefix.toUpperCase())) continue;
        const rest = nameSlash.substring(storePrefix.length);
        if (!rest) continue;

        if (this.vfIsFolder(vf.name)) {
          const trimmed = rest.endsWith('/') ? rest.slice(0, -1) : rest;
          if (trimmed.includes('/')) continue;
          if (seen.has(trimmed)) continue;
          seen.add(trimmed);
          if (matchesPattern(trimmed, filePat)) {
            results.push({ name: trimmed, size: 0, isDir: true });
          }
        } else {
          if (isRootC || rest.includes('/')) continue;
          const origRest = vf.name.replace(/\\/g, '/');
          const displayPart = origRest.substring(storePrefix.length);
          if (seen.has(rest)) continue;
          seen.add(rest);
          if (matchesPattern(rest, filePat)) {
            results.push({ name: displayPart, size: vf.size, isDir: false });
          }
        }
      }
    }

    if (dirPart === 'C:\\WINDOWS\\SYSTEM32\\' || dirPart === 'C:\\WINDOWS\\') {
      for (const [name, data] of additionalFiles) {
        if (matchesPattern(name, filePat)) {
          results.push({ name, size: data.byteLength, isDir: false });
        }
      }
    }

    // Also search additionalFiles for D:\ listings — these are companion files
    // loaded alongside the exe (e.g. .DAT files in the same directory)
    if (dirPart.startsWith('D:\\')) {
      const dirRel = dirPart.substring(3); // relative dir under D:\
      const seen = new Set(results.map(e => e.name.toUpperCase()));
      for (const [name, data] of additionalFiles) {
        const nameNorm = name.toUpperCase().replace(/\//g, '\\');
        // Check if this file is in the target directory
        const lastSep = nameNorm.lastIndexOf('\\');
        const fileDir = lastSep >= 0 ? nameNorm.substring(0, lastSep + 1) : '';
        const fileName = lastSep >= 0 ? nameNorm.substring(lastSep + 1) : nameNorm;
        if (fileDir !== dirRel.toUpperCase()) continue;
        if (seen.has(fileName)) continue;
        seen.add(fileName);
        if (matchesPattern(fileName, filePat)) {
          const displayName = lastSep >= 0 ? name.substring(lastSep + 1) : name;
          results.push({ name: displayName, size: data.byteLength, isDir: false });
        }
      }
    }

    // Generic: additionalFiles keyed by full path (e.g. C:\GAME\LEVEL.DAT)
    // match listings of their containing directory on any drive
    {
      const seen = new Set(results.map(e => e.name.toUpperCase()));
      for (const [name, data] of additionalFiles) {
        const nameNorm = name.toUpperCase().replace(/\//g, '\\');
        const lastSep = nameNorm.lastIndexOf('\\');
        if (lastSep < 0) continue;
        const fileDir = nameNorm.substring(0, lastSep + 1);
        const fileName = nameNorm.substring(lastSep + 1);
        if (fileDir !== dirPart) continue;
        if (seen.has(fileName)) continue;
        seen.add(fileName);
        if (matchesPattern(fileName, filePat)) {
          results.push({ name: name.replace(/\//g, '\\').substring(lastSep + 1), size: data.byteLength, isDir: false });
        }
      }
    }

    // Synthesize subdirectory and file entries for known C:\ paths
    if (dirPart.startsWith('C:\\')) {
      const dirNorm = dirPart.endsWith('\\') ? dirPart.slice(0, -1) : dirPart;
      for (const kd of KNOWN_DIRS) {
        if (kd === dirNorm) continue; // skip self
        const parent = kd.substring(0, kd.lastIndexOf('\\'));
        if (parent === dirNorm) {
          const childName = kd.substring(kd.lastIndexOf('\\') + 1);
          if (childName && matchesPattern(childName, filePat)) {
            if (!results.some(e => e.name.toUpperCase() === childName.toUpperCase())) {
              results.push({ name: childName, size: 0, isDir: true });
            }
          }
        }
      }
      // Synthesize files from KNOWN_FILES
      const knownFiles = KNOWN_FILES.get(dirNorm);
      if (knownFiles) {
        for (const kf of knownFiles) {
          if (matchesPattern(kf.name, filePat)) {
            if (!results.some(e => e.name.toUpperCase() === kf.name.toUpperCase())) {
              results.push({ name: kf.name, size: kf.size, isDir: false });
            }
          }
        }
      }
    }

    // Always include "." and ".." for wildcard directory listings
    if (filePat === '*.*' || filePat === '*') {
      const hasDot = results.some(e => e.name === '.');
      const hasDotDot = results.some(e => e.name === '..');
      if (!hasDot) results.unshift({ name: '.', size: 0, isDir: true });
      if (!hasDotDot) results.splice(1, 0, { name: '..', size: 0, isDir: true });
    }

    return results;
  }

  // ---- File system mutations ----

  createEmptyFile(resolved: string): boolean {
    return this.writeFile(resolved, new Uint8Array(0));
  }

  writeFile(resolved: string, data: Uint8Array): boolean {
    const upper = resolved.toUpperCase();
    if (isMemoryPath(upper)) {
      this.externalFiles.set(upper, { data, name: resolved.substring(resolved.lastIndexOf('\\') + 1) });
      return true;
    }
    if (!storedPath(upper).startsWith('D:\\')) return false;
    this.saveVirtualFile(this.storeNameOf(resolved), data);
    return true;
  }

  deleteFile(resolved: string): boolean {
    const upper = resolved.toUpperCase();
    if (isMemoryPath(upper)) return this.externalFiles.delete(upper);
    if (!storedPath(upper).startsWith('D:\\')) return false;
    const relPath = upper.substring(3);
    if (!relPath) return false;

    const idx = this.virtualFiles.findIndex(f => !this.vfIsFolder(f.name) && this.vfToRelPath(f.name) === relPath);
    if (idx < 0) return false;

    const name = this.virtualFiles[idx].name;
    this.virtualFiles.splice(idx, 1);
    this.virtualFileCache.delete(name.toUpperCase());
    if (this.onFileDelete) this.onFileDelete(name);
    return true;
  }

  createDirectory(resolved: string): boolean {
    let upper = resolved.toUpperCase();
    if (upper.endsWith('\\')) upper = upper.slice(0, -1);
    if (isMemoryPath(upper + '\\')) {
      if (KNOWN_DIRS.has(upper) || this.externalFiles.has(upper + '\\')) return false;
      this.externalFiles.set(upper + '\\', { data: new Uint8Array(0), name: resolved.substring(upper.lastIndexOf('\\') + 1, upper.length) });
      return true;
    }
    if (!storedDir(upper).startsWith('D:\\')) return true; // pretend success for other drives
    const relPath = upper.substring(3);
    if (!relPath) return false;
    const storeName = relPath.replace(/\\/g, '/') + '/';
    if (this.virtualFiles.some(f => f.name.toUpperCase() === storeName)) return false;
    const given = resolved.substring(3, 3 + relPath.length).replace(/\\/g, '/') + '/';
    const name = this.inKnownFolder(given === storeName ? storeName.toLowerCase() : given); // names from DOS are all capitals
    this.virtualFiles.push({ name, size: 0 });
    // Persist folder marker to IndexedDB
    if (this.onFileSave) this.onFileSave(name, new ArrayBuffer(0));
    return true;
  }

  removeDirectory(resolved: string): boolean {
    let upper = resolved.toUpperCase();
    if (upper.endsWith('\\')) upper = upper.slice(0, -1);
    if (isMemoryPath(upper + '\\')) return this.externalFiles.delete(upper + '\\');
    if (!storedDir(upper).startsWith('D:\\')) return true;
    const relPath = upper.substring(3);
    if (!relPath) return false;
    const storeName = relPath.replace(/\\/g, '/') + '/';
    const idx = this.virtualFiles.findIndex(f => f.name.toUpperCase() === storeName.toUpperCase());
    if (idx < 0) return false;
    const name = this.virtualFiles[idx].name;
    this.virtualFiles.splice(idx, 1);
    // Remove folder marker from IndexedDB
    if (this.onFileDelete) this.onFileDelete(name);
    return true;
  }

  storeNameOf(resolved: string): string { return this.inKnownFolder(resolved.substring(3).replace(/\\/g, '/')); }

  /** The name with its folders spelled as they were made, for the store tells capitals from small letters */
  private inKnownFolder(name: string): string {
    for (let end = name.lastIndexOf('/', name.length - 2); end > 0; end = name.lastIndexOf('/', end - 1)) {
      const upper = name.slice(0, end + 1).toUpperCase(), folder = this.virtualFiles.find(f => f.name.toUpperCase() === upper);
      if (folder) return folder.name + name.slice(end + 1);
    }
    return name;
  }

  saveVirtualFile(path: string, data: Uint8Array): void {
    const existing = this.virtualFiles.find(f => f.name.toUpperCase() === path.toUpperCase());
    const storeName = existing?.name ?? this.inKnownFolder(path);
    if (existing) {
      existing.size = data.length;
    } else {
      this.virtualFiles.push({ name: storeName, size: data.length });
    }
    // Update in-memory cache
    const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    this.virtualFileCache.set(storeName.toUpperCase(), ab);
    if (this.onFileSave) {
      this.onFileSave(storeName, ab);
    }
  }

  removeVirtualFile(srcRelPath: string, srcName: string): void {
    const idx = this.virtualFiles.findIndex(f => !this.vfIsFolder(f.name) && this.vfToRelPath(f.name) === srcRelPath);
    if (idx >= 0) {
      this.virtualFileCache.delete(this.virtualFiles[idx].name.toUpperCase());
      this.virtualFiles.splice(idx, 1);
    }
    if (this.onFileDelete) this.onFileDelete(srcName);
  }
}
