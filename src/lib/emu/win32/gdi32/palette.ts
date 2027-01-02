import type { Emulator } from '../../emulator';
import type { PaletteInfo, DCInfo } from './types';
import { deviceDepth, STATIC_COLORS, SYSTEM_PALETTE } from '../../device-palette';
import { DEFAULT_PALETTE } from '../types';
import { refreshPalettePixels, STOCK_BASE } from './_helpers';

export function registerPalette(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  const defaultPalette: PaletteInfo = { entries: Uint8Array.from(STATIC_COLORS.flatMap(color => [color >> 16, (color >> 8) & 0xFF, color & 0xFF, 0])), count: STATIC_COLORS.length };
  const paletteOf = (handle: number) => (handle === STOCK_BASE + DEFAULT_PALETTE ? defaultPalette : emu.handles.get<PaletteInfo>(handle));

  gdi32.register('CreatePalette', 1, () => {
    // LOGPALETTE: WORD palVersion, WORD palNumEntries, PALETTEENTRY[palNumEntries]
    const lpLogPal = emu.readArg(0);
    const numEntries = emu.memory.readU16(lpLogPal + 2);
    const entries = new Uint8Array(numEntries * 4);
    for (let i = 0; i < numEntries; i++) {
      const off = lpLogPal + 4 + i * 4;
      entries[i * 4]     = emu.memory.readU8(off);     // peRed
      entries[i * 4 + 1] = emu.memory.readU8(off + 1); // peGreen
      entries[i * 4 + 2] = emu.memory.readU8(off + 2); // peBlue
      entries[i * 4 + 3] = emu.memory.readU8(off + 3); // peFlags
    }
    const pal: PaletteInfo = { entries, count: numEntries };
    return emu.handles.alloc('palette', pal);
  });

  gdi32.register('SelectPalette', 3, () => {
    const hdc = emu.readArg(0);
    const hPal = emu.readArg(1);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const old = dc.selectedPalette;
    dc.selectedPalette = hPal === STOCK_BASE + DEFAULT_PALETTE ? 0 : hPal;
    dc.palette = emu.handles.get<PaletteInfo>(dc.selectedPalette);
    return old || STOCK_BASE + DEFAULT_PALETTE;
  });

  gdi32.register('RealizePalette', 1, () => 0);

  // UpdateColors(hdc) — refreshes client-area colors after a palette change.
  // Returns 0 (no unmatched entries) since we render in true color.
  gdi32.register('UpdateColors', 1, () => 0);

  gdi32.register('GetPaletteEntries', 4, () => {
    const hPal = emu.readArg(0);
    const iStart = emu.readArg(1);
    const nEntries = emu.readArg(2);
    const lpEntries = emu.readArg(3);
    const pal = paletteOf(hPal);
    if (!pal) return 0;
    if (!lpEntries) return pal.count;
    const count = Math.max(0, Math.min(nEntries, pal.count - iStart));
    for (let i = 0; i < count; i++) {
      const si = (iStart + i) * 4;
      emu.memory.writeU8(lpEntries + i * 4, pal.entries[si]);
      emu.memory.writeU8(lpEntries + i * 4 + 1, pal.entries[si + 1]);
      emu.memory.writeU8(lpEntries + i * 4 + 2, pal.entries[si + 2]);
      emu.memory.writeU8(lpEntries + i * 4 + 3, pal.entries[si + 3]);
    }
    return count;
  });

  gdi32.register('SetPaletteEntries', 4, () => {
    const hPal = emu.readArg(0);
    const iStart = emu.readArg(1);
    const nEntries = emu.readArg(2);
    const lpEntries = emu.readArg(3);
    const pal = emu.handles.get<PaletteInfo>(hPal);
    if (!pal || !lpEntries) return 0;
    const count = Math.min(nEntries, pal.count - iStart);
    for (let i = 0; i < count; i++) {
      const di = (iStart + i) * 4;
      pal.entries[di]     = emu.memory.readU8(lpEntries + i * 4);
      pal.entries[di + 1] = emu.memory.readU8(lpEntries + i * 4 + 1);
      pal.entries[di + 2] = emu.memory.readU8(lpEntries + i * 4 + 2);
      pal.entries[di + 3] = emu.memory.readU8(lpEntries + i * 4 + 3);
    }
    return count;
  });

  gdi32.register('GetSystemPaletteEntries', 4, () => { // (hdc, first, count, entries)
    const first = emu.readArg(1), to = emu.readArg(3), colors = SYSTEM_PALETTE.slice(first, first + emu.readArg(2));
    if (deviceDepth(emu) > 8) return 0;
    if (!to) return SYSTEM_PALETTE.length;
    colors.forEach((color, i) => emu.memory.copyFrom(to + i * 4, Uint8Array.of(color >> 16, color >> 8, color, 0)));
    return colors.length;
  });

  gdi32.register('AnimatePalette', 4, () => {
    // AnimatePalette(hPal, iStartIndex, cEntries, ppe)
    const hPal = emu.readArg(0);
    const iStart = emu.readArg(1);
    const nEntries = emu.readArg(2);
    const lpEntries = emu.readArg(3);
    const pal = emu.handles.get<PaletteInfo>(hPal);
    if (!pal || !lpEntries) return 0;
    // Only update entries with PC_RESERVED flag (0x01) — but we update all for simplicity
    const count = Math.min(nEntries, pal.count - iStart);
    for (let i = 0; i < count; i++) {
      const di = (iStart + i) * 4;
      pal.entries[di]     = emu.memory.readU8(lpEntries + i * 4);
      pal.entries[di + 1] = emu.memory.readU8(lpEntries + i * 4 + 1);
      pal.entries[di + 2] = emu.memory.readU8(lpEntries + i * 4 + 2);
      pal.entries[di + 3] = emu.memory.readU8(lpEntries + i * 4 + 3);
    }
    // Refresh all DCs that have this palette selected and have a palette index buffer
    for (const [dcHandle, dc] of emu.handles.findByType('dc') as [number, DCInfo][]) {
      if (dc.selectedPalette === hPal && dc.palIndexBuf) {
        refreshPalettePixels(dc, pal);
        emu.syncDCToCanvas(dcHandle);
      }
    }
    return 1;
  });

  gdi32.register('GetNearestPaletteIndex', 2, () => {
    // GetNearestPaletteIndex(hPal, crColor)
    const hPal = emu.readArg(0);
    const crColor = emu.readArg(1);
    const pal = paletteOf(hPal);
    if (!pal) return 0;
    const r = crColor & 0xFF;
    const g = (crColor >> 8) & 0xFF;
    const b = (crColor >> 16) & 0xFF;
    let bestIdx = 0, bestDist = Infinity;
    for (let i = 0; i < pal.count; i++) {
      const dr = pal.entries[i * 4] - r;
      const dg = pal.entries[i * 4 + 1] - g;
      const db = pal.entries[i * 4 + 2] - b;
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) { bestDist = dist; bestIdx = i; }
    }
    return bestIdx;
  });

  gdi32.register('CreateHalftonePalette', 1, () => {
    const entries = Uint8Array.from(SYSTEM_PALETTE.flatMap(color => [color >> 16, (color >> 8) & 0xFF, color & 0xFF, 0]));
    const pal: PaletteInfo = { entries, count: 256 };
    return emu.handles.alloc('palette', pal);
  });

  gdi32.register('ResizePalette', 2, () => { // (palette, entries)
    const pal = emu.handles.get<PaletteInfo>(emu.readArg(0)), count = emu.readArg(1);
    if (!pal || !count) return 0;
    const entries = new Uint8Array(count * 4);
    entries.set(pal.entries.subarray(0, entries.length));
    Object.assign(pal, { entries, count });
    return 1;
  });
}
