import type { ComMethods } from '../com-object';
import { IID_IDIRECT3DTEXTURE, IID_IDIRECT3DTEXTURE2 } from '../d3d/constants';
import { STOCK_BASE } from '../gdi32/_helpers';
import type { DCInfo } from '../gdi32/types';
import { BLACK_PEN, SYSTEM_FONT, WHITE_BRUSH } from '../types';
import {
  DDERR_CANNOTDETACHSURFACE, DDERR_DCALREADYCREATED, DDERR_INVALIDPARAMS, DDERR_INVALIDRECT, DDERR_NOCLIPPERATTACHED, DDERR_NOCOLORKEY,
  DDERR_NODC, DDERR_NOOVERLAYHW, DDERR_NOPALETTEATTACHED, DDERR_NORASTEROPHW, DDERR_NOTFLIPPABLE, DDERR_NOTFOUND, DDERR_NOTLOCKED,
  DDERR_SURFACENOTATTACHED, DDERR_UNSUPPORTED, DDERR_WASSTILLDRAWING, DDSCAPS_FLIP, DDSCAPS_MIPMAP, DDSCAPS_TEXTURE, DD_OK, EXTENDED_DESC_VERSION, E_NOINTERFACE,
  IID_IUNKNOWN, SURFACE_VERSIONS,
} from './constants';
import { addressOf, beforeAccess, pixelsChanged, type Context, type Surface, type View } from './context';
import { DEFAULT_PALETTE, clipRects } from './palette-clipper';
import {
  blit, boundsOf, bytesPerPixel, contains, fillRect, intersect, isEmpty, readRect, storeChanges, toImageData, type PaletteColors, type Rect,
} from './pixels';
import { writePixelFormat, writeSurfaceDesc } from './surface-desc';

/** Stack arguments of the IDirectDrawSurface7 methods; older versions have the first of them */
export const SURFACE_ARGS = [
  3, 1, 1, 2, 2, 6, 4, 6, 3, 3, 4, 3, 3, 2, 2, 2, 3, 2, 2, 3, 2, 2, 2, 3, 1,
  5, 2, 1, 2, 3, 3, 2, 2, 6, 2, 3, 2, 2, 2, 3, 5, 4, 2, 2, 1, 2, 2, 2, 2,
];

const DDBLT_ALPHA = 0x000001FF, DDBLT_COLORFILL = 0x400, DDBLT_DDFX = 0x800, DDBLT_KEYDEST = 0x2000, DDBLT_KEYDESTOVERRIDE = 0x4000;
const DDBLT_KEYSRC = 0x8000, DDBLT_KEYSRCOVERRIDE = 0x10000, DDBLT_ROP = 0x20000, DDBLT_DEPTHFILL = 0x2000000;
const DDBLTFX_MIRRORLEFTRIGHT = 0x2, DDBLTFX_MIRRORUPDOWN = 0x4;
const FX = { effects: 4, rop: 8, fillColor: 80, destKey: 84, sourceKey: 92 };
const SRCCOPY = 0x00CC0020, BLACKNESS = 0x00000042, WHITENESS = 0x00FF0062;
const DDBLTFAST_SRCCOLORKEY = 1, DDBLTFAST_DESTCOLORKEY = 2;
const DDLOCK_READONLY = 0x10;
const DDCKEY_DESTBLT = 2, DDCKEY_SRCBLT = 8;
const DDFLIP_WAIT = 0x1, DDFLIP_NOVSYNC = 0x8, DDFLIP_DONOTWAIT = 0x20;
const WAITS_BY_DEFAULT_VERSION = 7;
const R2_COPYPEN = 13, OPAQUE_BACKGROUND = 2, WHITE = 0xFFFFFF;
const SIZEOF_DDSCAPS2 = 16;

export function paletteOf(ctx: Context, surface: Surface): PaletteColors {
  const own = ctx.palettes.get(surface.palette) ?? ctx.palettes.get(surface.owner.primary?.palette ?? 0);
  return own?.colors ?? DEFAULT_PALETTE;
}

const textureAddresses = new WeakMap<Surface, number>();

/** QueryInterface(this, iid, out) */
export function querySurface(ctx: Context, surface: Surface, current = 1): number {
  const { emu } = ctx, iid = emu.memory.readU32(emu.readArg(1)), out = emu.readArg(2);
  const version = iid === IID_IUNKNOWN ? current : SURFACE_VERSIONS[iid];
  if (!out) return DDERR_INVALIDPARAMS;
  let address = version ? addressOf(ctx.surfaces, surface, version) : 0;
  if ((iid === IID_IDIRECT3DTEXTURE2 || iid === IID_IDIRECT3DTEXTURE) && surface.caps & DDSCAPS_TEXTURE) {
    address = textureAddresses.get(surface) ?? ctx.textures.create(surface);
    textureAddresses.set(surface, address);
  }
  emu.memory.writeU32(out, address);
  if (!address) return E_NOINTERFACE;
  surface.identity.references++;
  return DD_OK;
}

/** Levels of a texture, itself included; undefined when it has no smaller ones */
function mipLevels(surface: Surface): number | undefined {
  let count = 0;
  for (let level: Surface | undefined = surface; level && level.caps & DDSCAPS_MIPMAP; level = nextLevel(level)) count++;
  return count || undefined;
}
export const nextLevel = (surface: Surface): Surface | undefined => surface.attached.find(s => s.caps & DDSCAPS_MIPMAP);

export function presentSurface(ctx: Context, surface: Surface, area: Rect = boundsOf(surface)): void {
  if (surface.isPrimary) ctx.display.present(surface, area, paletteOf(ctx, surface), (...to) => ctx.pictures?.show(surface, ...to) ?? false);
}

function flip(ctx: Context, front: Surface, target: Surface | undefined): void {
  const ring = [front];
  if (target) ring.push(target);
  else for (let next = front.attached[0]; next && next !== front; next = next.attached[0]) ring.push(next);
  const contents = ring.map(({ pixels, picture }) => ({ pixels, picture }));
  ring.forEach((surface, i) => { Object.assign(surface, contents[(i + 1) % ring.length]); surface.revision++; });
  ctx.display.noteFlip();
  presentSurface(ctx, front);
}

export function surfaceMethods(context: () => Context, destroy: (surface: Surface) => void) {
  return (get: () => View<Surface>): ComMethods => {
    const ctx = context();
    const { emu, display } = ctx;
    const surface = (): Surface => get().object;
    const argSurface = (index: number): Surface | undefined => ctx.surfaces.get(emu.readArg(index))?.object;
    const out = (index: number, value: number): number => {
      const address = emu.readArg(index);
      if (!address) return DDERR_INVALIDPARAMS;
      emu.memory.writeU32(address, value);
      return DD_OK;
    };
    const areaArg = (index: number, s: Surface): Rect => {
      const address = emu.readArg(index);
      return address ? readRect(emu.memory, address) : boundsOf(s);
    };

    const copy = (dst: Surface, to: Rect, src: Surface, from: Rect, clip: Rect[], options: { sourceKey?: number; destKey?: number; mirrorX?: boolean; mirrorY?: boolean }): number => {
      if (isEmpty(to) || isEmpty(from) || !contains(boundsOf(src), from)) return DDERR_INVALIDRECT;
      if (!ctx.pictures?.copy(dst, to, src, from, clip, options)) {
        const palettes = { sourcePalette: paletteOf(ctx, src), destPalette: paletteOf(ctx, dst) };
        for (const s of [src, dst]) beforeAccess(ctx, s);
        for (const area of clip) blit(emu.memory, dst, to, src, from, area, { ...options, ...palettes });
        pixelsChanged(dst);
      }
      presentSurface(ctx, dst, to);
      return DD_OK;
    };

    const blt = (): number => { // Blt(this, destRect, source, sourceRect, flags, fx)
      const dst = surface(), src = argSurface(2), flags = emu.readArg(4), fx = emu.readArg(5);
      const to = areaArg(1, dst);
      const bounds = boundsOf(dst);
      const clipper = ctx.clippers.get(dst.clipper);
      if (!clipper && !contains(bounds, to)) return DDERR_INVALIDRECT;
      const clip = ((clipper && clipRects(emu, clipper)) ?? [bounds]).map(r => intersect(r, bounds));
      const fxField = (offset: number): number => (fx ? emu.memory.readU32(fx + offset) : 0);
      if (flags & DDBLT_ALPHA) return DDERR_UNSUPPORTED;

      let fill = flags & (DDBLT_COLORFILL | DDBLT_DEPTHFILL) ? fxField(FX.fillColor) : undefined;
      if (flags & DDBLT_ROP) {
        const rop = fxField(FX.rop);
        if (rop === BLACKNESS) fill = 0;
        else if (rop === WHITENESS) fill = 0xFFFFFFFF;
        else if (rop !== SRCCOPY) return DDERR_NORASTEROPHW;
      }
      if (fill !== undefined) {
        const areas = clip.map(r => intersect(r, to)).filter(area => !isEmpty(area));
        if (!ctx.pictures?.fill(dst, areas, fill)) {
          beforeAccess(ctx, dst);
          for (const area of areas) fillRect(emu.memory, dst, area, fill);
          pixelsChanged(dst);
        }
        presentSurface(ctx, dst, to);
        return DD_OK;
      }
      if (!src) return DDERR_INVALIDPARAMS;
      const effects = flags & DDBLT_DDFX ? fxField(FX.effects) : 0;
      const sourceKey = flags & DDBLT_KEYSRCOVERRIDE ? fxField(FX.sourceKey) : flags & DDBLT_KEYSRC ? src.sourceKey : undefined;
      const destKey = flags & DDBLT_KEYDESTOVERRIDE ? fxField(FX.destKey) : flags & DDBLT_KEYDEST ? dst.destKey : undefined;
      if ((flags & (DDBLT_KEYSRC | DDBLT_KEYSRCOVERRIDE) && sourceKey === undefined)
        || (flags & (DDBLT_KEYDEST | DDBLT_KEYDESTOVERRIDE) && destKey === undefined)) return DDERR_INVALIDPARAMS;
      return copy(dst, to, src, areaArg(3, src), clip, {
        sourceKey, destKey,
        mirrorX: (effects & DDBLTFX_MIRRORLEFTRIGHT) !== 0, mirrorY: (effects & DDBLTFX_MIRRORUPDOWN) !== 0,
      });
    };

    const bltFast = (): number => { // BltFast(this, x, y, source, sourceRect, flags)
      const dst = surface(), left = emu.readArg(1) | 0, top = emu.readArg(2) | 0, src = argSurface(3), flags = emu.readArg(5);
      if (!src) return DDERR_INVALIDPARAMS;
      const from = areaArg(4, src);
      const to = { left, top, right: left + from.right - from.left, bottom: top + from.bottom - from.top };
      if (!contains(boundsOf(dst), to)) return DDERR_INVALIDRECT;
      return copy(dst, to, src, from, [to], {
        sourceKey: flags & DDBLTFAST_SRCCOLORKEY ? src.sourceKey : undefined,
        destKey: flags & DDBLTFAST_DESTCOLORKEY ? dst.destKey : undefined,
      });
    };

    const flipMethod = (): number | undefined => { // Flip(this, target, flags)
      const front = surface(), target = argSurface(1), flags = emu.readArg(2);
      if (!front.isPrimary || !front.attached.length) return DDERR_NOTFLIPPABLE;
      const exchange = (): number => { flip(ctx, front, target); return DD_OK; };
      const delay = flags & DDFLIP_NOVSYNC ? 0 : display.flipDelay();
      const waits = get().version >= WAITS_BY_DEFAULT_VERSION ? !(flags & DDFLIP_DONOTWAIT) : (flags & DDFLIP_WAIT) !== 0;
      if (delay > 0 && !waits) return DDERR_WASSTILLDRAWING;
      return display.waitThen(delay, exchange, SURFACE_ARGS[11] * 4);
    };

    const describe = (address: number, s: Surface, pixels?: number): void =>
      writeSurfaceDesc(emu.memory, address, get().version >= EXTENDED_DESC_VERSION, { ...s, pixels, mipLevels: mipLevels(s) });

    const lock = (): number => { // Lock(this, rect, desc, flags, event)
      const s = surface(), area = areaArg(1, s), desc = emu.readArg(2);
      if (!desc) return DDERR_INVALIDPARAMS;
      if (isEmpty(area) || !contains(boundsOf(s), area)) return DDERR_INVALIDRECT;
      beforeAccess(ctx, s);
      s.lockedArea = area;
      s.lockedForReading = (emu.readArg(3) & DDLOCK_READONLY) !== 0;
      describe(desc, s, s.pixels + area.top * s.pitch + area.left * bytesPerPixel(s.format));
      return DD_OK;
    };

    const getDC = (): number => {
      const s = surface();
      if (s.dc) return DDERR_DCALREADYCREATED;
      beforeAccess(ctx, s);
      const canvas = new OffscreenCanvas(s.width, s.height);
      const canvasCtx = canvas.getContext('2d', { willReadFrequently: true })!;
      canvasCtx.imageSmoothingEnabled = false;
      const before = toImageData(emu.memory, s, boundsOf(s), paletteOf(ctx, s));
      canvasCtx.putImageData(before, 0, 0);
      const dc: DCInfo = {
        canvas, ctx: canvasCtx, hwnd: 0,
        selectedBitmap: 0, selectedPen: STOCK_BASE + BLACK_PEN, selectedBrush: STOCK_BASE + WHITE_BRUSH, selectedFont: STOCK_BASE + SYSTEM_FONT, selectedPalette: 0,
        textColor: 0, bkColor: WHITE, bkMode: OPAQUE_BACKGROUND, penPosX: 0, penPosY: 0, rop2: R2_COPYPEN,
        sharpText: s.sourceKey !== undefined,
      };
      s.dc = { handle: emu.handles.alloc('dc', dc), before };
      return out(1, s.dc.handle);
    };

    const releaseDC = (): number => {
      const s = surface();
      if (!s.dc || s.dc.handle !== emu.readArg(1)) return DDERR_NODC;
      const { handle, before } = s.dc;
      s.dc = null;
      const dc = emu.handles.get<DCInfo>(handle);
      if (dc) storeChanges(emu.memory, s, before, dc.ctx.getImageData(0, 0, s.width, s.height), paletteOf(ctx, s));
      emu.handles.free(handle);
      pixelsChanged(s);
      presentSurface(ctx, s);
      return DD_OK;
    };

    const release = (): number => {
      const s = surface();
      if (!s.identity.references) return 0;
      if (--s.identity.references === 0) destroy(s);
      return s.identity.references;
    };

    /** Attach a palette or clipper, which is an interface address with a reference count */
    const attach = (slot: 'palette' | 'clipper'): number => {
      const s = surface(), address = emu.readArg(1);
      const type = slot === 'palette' ? ctx.palettes : ctx.clippers;
      const next = type.get(address), previous = type.get(s[slot]);
      if (next) next.references++;
      if (previous) previous.references--;
      s[slot] = next ? address : 0;
      if (slot === 'palette') presentSurface(ctx, s);
      return DD_OK;
    };
    const attachment = (slot: 'palette' | 'clipper', missing: number): number => {
      const address = surface()[slot];
      const object = (slot === 'palette' ? ctx.palettes : ctx.clippers).get(address);
      if (!object) return missing;
      object.references++;
      return out(1, address);
    };

    return {
      0: () => querySurface(ctx, surface(), get().version),
      1: () => ++surface().identity.references,
      2: release,
      3: () => { // AddAttachedSurface(this, surface)
        const other = argSurface(1);
        if (!other) return DDERR_INVALIDPARAMS;
        other.identity.references++;
        surface().attached.push(other);
        return DD_OK;
      },
      5: blt,
      7: bltFast,
      8: () => { // DeleteAttachedSurface(this, flags, surface)
        const { attached } = surface(), other = argSurface(2);
        if (attached.some(s => s.caps & DDSCAPS_FLIP)) return DDERR_CANNOTDETACHSURFACE;
        if (other && !attached.includes(other)) return DDERR_SURFACENOTATTACHED;
        for (const s of other ? [other] : [...attached]) {
          attached.splice(attached.indexOf(s), 1);
          s.identity.references--;
        }
        return DD_OK;
      },
      9: () => { // EnumAttachedSurfaces(this, context, callback)
        const context = emu.readArg(1), callback = emu.readArg(2);
        const extended = get().version >= EXTENDED_DESC_VERSION, version = get().version;
        const desc = emu.allocHeap(SIZEOF_DDSCAPS2 * 8);
        for (const s of surface().attached) {
          writeSurfaceDesc(emu.memory, desc, extended, s);
          s.identity.references++;
          if (emu.callCallback(callback, [addressOf(ctx.surfaces, s, version), desc, context]) === 0) break;
        }
        return DD_OK;
      },
      11: flipMethod,
      12: () => { // GetAttachedSurface(this, caps, out)
        const wanted = emu.memory.readU32(emu.readArg(1));
        const found = surface().attached.find(s => (s.caps & wanted) === wanted);
        if (!found) { out(2, 0); return DDERR_NOTFOUND; }
        found.identity.references++;
        return out(2, addressOf(ctx.surfaces, found, get().version));
      },
      13: () => DD_OK, // GetBltStatus
      14: () => { // GetCaps(this, caps)
        const address = emu.readArg(1);
        if (get().version >= EXTENDED_DESC_VERSION) emu.memory.fill(address, SIZEOF_DDSCAPS2, 0);
        return out(1, surface().caps);
      },
      15: () => attachment('clipper', DDERR_NOCLIPPERATTACHED),
      16: () => { // GetColorKey(this, flags, key)
        const key = emu.readArg(1) & DDCKEY_SRCBLT ? surface().sourceKey : surface().destKey;
        if (key === undefined) return DDERR_NOCOLORKEY;
        emu.memory.writeU32(emu.readArg(2) + 4, key);
        return out(2, key);
      },
      17: getDC,
      18: () => (display.flipDelay() > 0 ? DDERR_WASSTILLDRAWING : DD_OK), // GetFlipStatus
      19: () => DDERR_NOOVERLAYHW,
      20: () => attachment('palette', DDERR_NOPALETTEATTACHED),
      21: () => { writePixelFormat(emu.memory, emu.readArg(1), surface().format); return DD_OK; },
      22: () => { describe(emu.readArg(1), surface()); return DD_OK; },
      24: () => DD_OK, // IsLost
      25: lock,
      26: releaseDC,
      27: () => DD_OK, // Restore
      28: () => attach('clipper'),
      29: () => { // SetColorKey(this, flags, key)
        const flags = emu.readArg(1), address = emu.readArg(2);
        const key = address ? emu.memory.readU32(address) : undefined;
        if (flags & DDCKEY_SRCBLT) surface().sourceKey = key;
        if (flags & DDCKEY_DESTBLT) surface().destKey = key;
        return DD_OK;
      },
      30: () => DDERR_NOOVERLAYHW,
      31: () => attach('palette'),
      32: () => { // Unlock(this, rect)
        const s = surface(), area = s.lockedArea;
        if (!area) return DDERR_NOTLOCKED;
        s.lockedArea = null;
        if (s.lockedForReading) return DD_OK;
        pixelsChanged(s);
        presentSurface(ctx, s, area);
        return DD_OK;
      },
      33: () => DDERR_NOOVERLAYHW,
      34: () => DDERR_NOOVERLAYHW,
      35: () => DDERR_NOOVERLAYHW,
      36: () => { // GetDDInterface(this, out)
        const { owner } = surface();
        owner.identity.references++;
        return out(1, addressOf(ctx.directDraws, owner, get().version));
      },
    };
  };
}
