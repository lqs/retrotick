import { REG_SZ } from './emu/win32/types';

export interface RegistryValue {
  type: number; // REG_*
  data: Uint8Array;
  /** As it was written; the store looks names up in lower case */
  name?: string;
  /** Whether a text is in UTF-16 or in the ANSI code page; unknown for values saved long ago */
  wide?: boolean;
}

export interface RegistryKey {
  name?: string;
  values: Map<string, RegistryValue>;
  subKeys: Set<string>;
}

type SavedValue = { type: number; data: number[]; name?: string; wide?: boolean };

// Predefined root key handles
const HKEY_CLASSES_ROOT = 0x80000000;
const HKEY_CURRENT_USER = 0x80000001;
const HKEY_LOCAL_MACHINE = 0x80000002;
const HKEY_USERS = 0x80000003;
const HKEY_CURRENT_CONFIG = 0x80000005;
const HKEY_DYN_DATA = 0x80000006;

const ROOT_HANDLES = new Map<number, string>([
  [HKEY_CLASSES_ROOT, 'hkey_classes_root'],
  [HKEY_CURRENT_USER, 'hkey_current_user'],
  [HKEY_LOCAL_MACHINE, 'hkey_local_machine'],
  [HKEY_USERS, 'hkey_users'],
  [HKEY_CURRENT_CONFIG, 'hkey_current_config'],
  [HKEY_DYN_DATA, 'hkey_dyn_data'],
  // Win16 uses small integer handles for root keys (HKEY_CLASSES_ROOT = 1)
  [1, 'hkey_classes_root'],
]);

const REG_CREATED_NEW_KEY = 1;
const REG_OPENED_EXISTING_KEY = 2;

const WINDOWS_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion';
const WINDOWS_VALUES = { ProgramFilesDir: 'C:\\Program Files', CommonFilesDir: 'C:\\Program Files\\Common Files' };

/** HKEY_CLASSES_ROOT is a view of a key of HKEY_LOCAL_MACHINE: one path for both */
const CLASSES = 'hkey_local_machine\\software\\classes';
const redirect = (path: string): string =>
  (path === CLASSES || path.startsWith(`${CLASSES}\\`) ? `hkey_classes_root${path.slice(CLASSES.length)}` : path);

export class RegistryStore {
  private keys = new Map<string, RegistryKey>();
  private handleToPath = new Map<number, string>();
  private nextHandle = 0x2000;
  onChange?: () => void;

  constructor() {
    // Ensure root keys exist
    for (const path of ROOT_HANDLES.values()) {
      this.ensureKey(path);
    }
  }

  private clean(path: string): string {
    return path.replace(/\/+/g, '\\').replace(/\\+$/, '');
  }

  private normalize(path: string): string {
    return redirect(this.clean(path).toLowerCase());
  }

  private ensureKey(path: string): RegistryKey {
    let key = this.keys.get(path);
    if (!key) {
      key = { values: new Map(), subKeys: new Set() };
      this.keys.set(path, key);
    }
    return key;
  }

  private resolveParent(hKey: number): string | null {
    const root = ROOT_HANDLES.get(hKey >>> 0);
    if (root) return root;
    return this.handleToPath.get(hKey) ?? null;
  }

  private allocHandle(path: string): number {
    const h = this.nextHandle++;
    this.handleToPath.set(h, path);
    return h;
  }

  createKey(hParent: number, subKey: string): { handle: number; disposition: number } | null {
    const parentPath = this.resolveParent(hParent);
    if (parentPath === null) return null;
    const fullPath = subKey ? this.normalize(parentPath + '\\' + subKey) : parentPath;

    const existed = this.keys.has(fullPath);
    this.ensureKey(fullPath);

    // Ensure all intermediate keys exist and register subkey relationships
    if (subKey) {
      const parts = this.clean(subKey).split('\\');
      let current = parentPath;
      for (const part of parts) {
        const parentKey = this.ensureKey(current);
        const lower = part.toLowerCase(), next = redirect(current + '\\' + lower);
        parentKey.subKeys.add(lower);
        this.ensureKey(next).name ??= part;
        current = next;
      }
    }

    this.onChange?.();
    return {
      handle: this.allocHandle(fullPath),
      disposition: existed ? REG_OPENED_EXISTING_KEY : REG_CREATED_NEW_KEY,
    };
  }

  openKey(hParent: number, subKey: string): number | null {
    const parentPath = this.resolveParent(hParent);
    if (parentPath === null) return null;
    const fullPath = subKey ? this.normalize(parentPath + '\\' + subKey) : parentPath;
    if (!this.keys.has(fullPath)) return null;
    return this.allocHandle(fullPath);
  }

  closeKey(handle: number): void {
    this.handleToPath.delete(handle);
  }

  setValue(handle: number, name: string, type: number, data: Uint8Array, wide?: boolean): boolean {
    const path = this.resolveParent(handle);
    if (path === null) return false;
    const key = this.keys.get(path);
    if (!key) return false;
    const lower = name.toLowerCase();
    key.values.set(lower, { type, data: new Uint8Array(data), name: key.values.get(lower)?.name ?? name, wide });
    this.onChange?.();
    return true;
  }

  queryValue(handle: number, name: string): RegistryValue | null {
    const path = this.resolveParent(handle);
    if (path === null) return null;
    const key = this.keys.get(path);
    if (!key) return null;
    return key.values.get(name.toLowerCase()) ?? null;
  }

  deleteValue(handle: number, name: string): boolean {
    const path = this.resolveParent(handle);
    if (path === null) return false;
    const key = this.keys.get(path);
    if (!key) return false;
    const deleted = key.values.delete(name.toLowerCase());
    if (deleted) this.onChange?.();
    return deleted;
  }

  /** Delete a key with all that is below it */
  deleteTree(hParent: number, subKey: string): boolean {
    const parentPath = this.resolveParent(hParent);
    const key = parentPath === null ? undefined : this.keys.get(this.normalize(parentPath + '\\' + subKey));
    for (const name of [...key?.subKeys ?? []]) this.deleteTree(hParent, subKey + '\\' + name);
    return this.deleteKey(hParent, subKey);
  }

  deleteKey(hParent: number, subKey: string): boolean {
    const parentPath = this.resolveParent(hParent);
    if (parentPath === null) return false;
    const fullPath = this.normalize(parentPath + '\\' + subKey);
    const key = this.keys.get(fullPath);
    if (!key) return false;
    // Windows doesn't allow deleting keys with subkeys
    if (key.subKeys.size > 0) return false;
    this.keys.delete(fullPath);
    const cut = fullPath.lastIndexOf('\\');
    this.keys.get(fullPath.slice(0, cut))?.subKeys.delete(fullPath.slice(cut + 1));
    this.onChange?.();
    return true;
  }

  enumKey(handle: number, index: number): string | null {
    const path = this.resolveParent(handle);
    if (path === null) return null;
    const key = this.keys.get(path);
    if (!key) return null;
    const arr = Array.from(key.subKeys);
    if (index >= arr.length) return null;
    return this.keys.get(`${path}\\${arr[index]}`)?.name ?? arr[index];
  }

  enumValue(handle: number, index: number): { name: string; type: number; data: Uint8Array } | null {
    const path = this.resolveParent(handle);
    if (path === null) return null;
    const key = this.keys.get(path);
    if (!key) return null;
    const entries = Array.from(key.values.entries());
    if (index >= entries.length) return null;
    const [name, val] = entries[index];
    return { name: val.name ?? name, type: val.type, data: val.data };
  }

  /** Add the values that every Windows has, where they are missing */
  addSystemValues(): void {
    const key = this.createKey(HKEY_LOCAL_MACHINE, WINDOWS_KEY);
    if (!key) return;
    for (const [name, text] of Object.entries(WINDOWS_VALUES)) {
      if (!this.queryValue(key.handle, name)) this.setValue(key.handle, name, REG_SZ, new TextEncoder().encode(text + '\0'), false);
    }
    this.closeKey(key.handle);
  }

  // Serialization for IndexedDB persistence
  serialize(): object {
    const result: Record<string, { name?: string; values: [string, SavedValue][]; subKeys: string[] }> = {};
    for (const [path, key] of this.keys) {
      const values: [string, SavedValue][] = [];
      for (const [name, val] of key.values) {
        values.push([name, { type: val.type, data: Array.from(val.data), name: val.name, wide: val.wide }]);
      }
      result[path] = { name: key.name, values, subKeys: Array.from(key.subKeys) };
    }
    return result;
  }

  deserialize(obj: unknown): void {
    this.keys.clear();
    if (!obj || typeof obj !== 'object') return;
    for (const [path, entry] of Object.entries(obj) as [string, { name?: string; values?: [string, SavedValue][]; subKeys?: string[] }][]) {
      const values = new Map<string, RegistryValue>();
      if (Array.isArray(entry.values)) {
        for (const [name, val] of entry.values) {
          values.set(name, { type: val.type, data: new Uint8Array(val.data), name: val.name, wide: val.wide });
        }
      }
      const subKeys = new Set<string>(entry.subKeys || []);
      const at = redirect(path), known = this.keys.get(at); // both views of the classes may have been saved
      this.keys.set(at, known ? { name: known.name, values: new Map([...values, ...known.values]), subKeys: new Set([...subKeys, ...known.subKeys]) } : { name: entry.name, values, subKeys });
    }
    // Ensure root keys exist
    for (const path of ROOT_HANDLES.values()) {
      this.ensureKey(path);
    }
  }
}
