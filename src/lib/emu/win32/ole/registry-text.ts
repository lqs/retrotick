import type { RegistryValue } from '../../../registry-store';
import type { Emulator } from '../../emulator';
import { decodeMBCS } from '../../memory';
import { REG_SZ } from '../types';

const textOf = ({ data, wide }: RegistryValue): string =>
  (wide ? String.fromCharCode(...new Uint16Array(data.slice(0, data.length & ~1).buffer)) : decodeMBCS(data)).replace(/\0.*$/s, '');

/** A text of the registry, by default the one of the key itself */
export function readRegistryText(emu: Emulator, root: number, path: string, name = ''): string | null {
  const store = emu.registryStore, key = store?.openKey(root, path);
  if (!store || !key) return null;
  const value = store.queryValue(key, name);
  store.closeKey(key);
  return value ? textOf(value) : null;
}

export function writeRegistryText(emu: Emulator, root: number, path: string, text: string, name = ''): boolean {
  const store = emu.registryStore, created = store?.createKey(root, path);
  if (!store || !created) return false;
  store.setValue(created.handle, name, REG_SZ, new Uint8Array(Uint16Array.from(`${text}\0`, unit => unit.charCodeAt(0)).buffer), true);
  store.closeKey(created.handle);
  return true;
}
