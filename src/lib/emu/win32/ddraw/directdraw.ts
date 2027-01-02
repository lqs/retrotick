import type { ComMethods } from '../com-object';
import { Identity } from '../com-class';
import { IID_IDIRECT3D3 } from '../d3d/constants';
import {
  DDERR_INVALIDMODE, DDERR_INVALIDPARAMS, DDERR_INVALIDPIXELFORMAT, DDERR_NOEXCLUSIVEMODE, DDERR_NOFOCUSWINDOW, DDERR_NOOVERLAYHW,
  DDERR_NOTFOUND, DDERR_PRIMARYSURFACEALREADYEXISTS, DDRAW_VERSIONS, DDSCAPS_BACKBUFFER, DDSCAPS_COMPLEX, DDSCAPS_FLIP,
  DDSCAPS_FRONTBUFFER, DDSCAPS_LOCALVIDMEM, DDSCAPS_MIPMAP, DDSCAPS_OFFSCREENPLAIN, DDSCAPS_PALETTE, DDSCAPS_PRIMARYSURFACE, DDSCAPS_SYSTEMMEMORY,
  DDSCAPS_TEXTURE, DDSCAPS_VIDEOMEMORY, DDSCAPS_VISIBLE, DDSCAPS_ZBUFFER, DDSCAPS_3DDEVICE, DDSCL_CREATEDEVICEWINDOW, DDSCL_EXCLUSIVE, DDSCL_SETFOCUSWINDOW, DD_OK, EXTENDED_DESC_VERSION, E_NOINTERFACE, IID_IUNKNOWN,
  REFRESH_RATE, VIDEO_MEMORY,
} from './constants';
import { addressOf, type Context, type DirectDraw, type Surface, type View } from './context';
import { FRAME_MS } from './display';
import { createPalette } from './palette-clipper';
import { boundsOf, defaultFormat, depthFormat, fillRect, type PixelFormat } from './pixels';
import { descSize, pitchFor, readPixelFormat, readSurfaceDesc, writeSurfaceDesc } from './surface-desc';

const SET_DISPLAY_MODE = 21;
/** Stack arguments of the IDirectDraw7 methods; older versions have the first of them */
const DDRAW_ARGS = [3, 1, 1, 1, 4, 5, 4, 3, 5, 5, 1, 3, 2, 3, 2, 2, 2, 2, 2, 1, 3, 6, 3, 4, 3, 1, 1, 3, 4, 3];
export const directDrawArgs = (version: number): number[] =>
  DDRAW_ARGS.map((count, method) => (method === SET_DISPLAY_MODE && version === 1 ? 4 : count)); // has no refresh rate and flags

const DDSCAPS_OVERLAY = 0x80;
const MODES: [number, number][] = [[320, 200], [320, 240], [400, 300], [512, 384], [640, 400], [640, 480], [800, 600], [1024, 768], [1280, 1024]];
const MODE_DEPTHS = [8, 16, 32], SUPPORTED_DEPTHS = [8, 16, 24, 32];
const DDENUMRET_CANCEL = 0;
/** DDDEVICEIDENTIFIER2; before version 7 it ends before the certification level */
const IDENTIFIER = { description: 512, version: 1024, size: 1068 }, LEVELED_IDENTIFIER_VERSION = 7;
const DRIVER_FILE = 'display.dll', DRIVER_VERSION = 0x00040000; // 4.0
export const DRIVER_DESCRIPTION = 'Primary Display Driver';
const DEPTH_BITS = 16;
const DDWAITVB_BLOCKEND = 4;

const CAPS = { all: 4, colorKey: 12, effects: 16, palette: 24, videoTotal: 60, videoFree: 64, rops: 100, surface: 132 };
const DDCAPS_SUPPORTED = 0x00000001 | 0x00000040 | 0x00000200 | 0x00000400 | 0x00008000 | 0x00400000 | 0x04000000; // 3D, BLT, BLTSTRETCH, GDI, PALETTE, COLORKEY, BLTCOLORFILL
const DDCAPS_CANBLTSYSMEM = 0x80000000;
const DDCKEYCAPS_SUPPORTED = 0x00000001 | 0x00000200; // DESTBLT, SRCBLT
const DDFXCAPS_SUPPORTED = 0x00000040 | 0x00000100 | 0x00000200 | 0x00000800 | 0x00002000 | 0x00008000; // mirror, shrink and stretch
const DDPCAPS_SUPPORTED = 0x00000004 | 0x00000010 | 0x00000040; // 8BIT, PRIMARYSURFACE, ALLOW256
const ROP_SRCCOPY = 0xCC, ROP_BLACKNESS = 0x00, ROP_WHITENESS = 0xFF;

/** Memory of released surfaces by size, for the next ones */
class PixelMemory {
  private readonly free = new Map<number, number[]>();
  constructor(private readonly ctx: Context) {}
  allocate(size: number): number { return this.free.get(size)?.pop() ?? this.ctx.emu.allocVirtual(0, size); }
  release(address: number, size: number): void {
    const list = this.free.get(size);
    if (list) list.push(address); else this.free.set(size, [address]);
  }
}

export class SurfaceFactory {
  private readonly memory: PixelMemory;
  constructor(private readonly ctx: Context) { this.memory = new PixelMemory(ctx); }

  /** Create what a description asks for; returns an error code or stores the interface address */
  create(owner: DirectDraw, version: number, descAddress: number, outAddress: number): number {
    const { ctx } = this, { emu, display } = ctx;
    const desc = readSurfaceDesc(emu.memory, descAddress);
    const { caps } = desc;
    if (caps & DDSCAPS_OVERLAY) return DDERR_NOOVERLAYHW;
    const isPrimary = (caps & DDSCAPS_PRIMARYSURFACE) !== 0;
    if (isPrimary && owner.primary) return DDERR_PRIMARYSURFACEALREADYEXISTS;
    const width = isPrimary ? display.width : desc.width, height = isPrimary ? display.height : desc.height;
    if (!width || !height) return DDERR_INVALIDPARAMS;
    const format = this.formatFor(caps, desc, isPrimary);
    if (!format) return DDERR_INVALIDPIXELFORMAT;

    const memoryCaps = caps & DDSCAPS_SYSTEMMEMORY ? 0 : DDSCAPS_VIDEOMEMORY | DDSCAPS_LOCALVIDMEM;
    const plain = caps & (DDSCAPS_PRIMARYSURFACE | DDSCAPS_TEXTURE | DDSCAPS_ZBUFFER) ? 0 : DDSCAPS_OFFSCREENPLAIN;
    const chained = desc.backBuffers > 0 ? DDSCAPS_FRONTBUFFER : 0;
    const surface = this.allocate(owner, width, height, format, caps | memoryCaps | plain | chained | (isPrimary ? DDSCAPS_VISIBLE : 0), desc);
    surface.sourceKey = desc.sourceKey;
    surface.destKey = desc.destKey;
    surface.isPrimary = isPrimary;
    if (isPrimary) owner.primary = surface;

    let last = surface;
    for (let i = 0; i < desc.backBuffers; i++) {
      const back = this.allocate(owner, width, height, format, DDSCAPS_FLIP | DDSCAPS_COMPLEX | memoryCaps | (caps & DDSCAPS_3DDEVICE) | (i === 0 ? DDSCAPS_BACKBUFFER : 0));
      back.container = surface;
      last.attached.push(back);
      last = back;
    }
    if (last !== surface) last.attached.push(surface);
    if (caps & DDSCAPS_MIPMAP && caps & DDSCAPS_COMPLEX) this.addLevels(surface, desc.mipLevels ?? Infinity);
    emu.memory.writeU32(outAddress, addressOf(ctx.surfaces, surface, version));
    return DD_OK;
  }

  /** Create the smaller pictures of a texture, each half as large as the one before */
  private addLevels(surface: Surface, count: number): void {
    let last = surface;
    for (let i = 1; i < count && (last.width > 1 || last.height > 1); i++) {
      const level = this.allocate(surface.owner, Math.max(1, last.width >> 1), Math.max(1, last.height >> 1), surface.format, surface.caps);
      level.container = surface;
      last.attached.push(level);
      last = level;
    }
  }

  private formatFor(caps: number, desc: ReturnType<typeof readSurfaceDesc>, isPrimary: boolean): PixelFormat | undefined {
    const { emu, display } = this.ctx;
    const format = desc.formatAddress && !isPrimary ? readPixelFormat(emu.memory, desc.formatAddress) : undefined;
    if (caps & DDSCAPS_ZBUFFER) return format ?? (desc.depthBits === DEPTH_BITS ? depthFormat(DEPTH_BITS) : undefined);
    return desc.formatAddress && !isPrimary ? format : defaultFormat(display.bpp);
  }

  private allocate(owner: DirectDraw, width: number, height: number, format: PixelFormat, caps: number, given: { pixels?: number; pitch?: number } = {}): Surface {
    const ownsPixels = !given.pixels;
    const pitch = (!ownsPixels && given.pitch) || pitchFor(width, format.bpp);
    const surface: Surface = {
      identity: new Identity(), owner, width, height, pitch, format, caps: caps >>> 0, isPrimary: false, ownsPixels,
      pixels: given.pixels || this.memory.allocate(pitch * height), attached: [], palette: 0, clipper: 0, lockedArea: null, revision: 0, picture: null, container: null, dc: null,
    };
    if (ownsPixels) fillRect(this.ctx.emu.memory, surface, boundsOf(surface), 0);
    return surface;
  }

  destroy = (surface: Surface): void => {
    const { owner } = surface;
    if (surface.container) return; // lives as long as that one
    const all = [surface];
    for (let i = 0; i < all.length; i++) all.push(...all[i].attached.filter(s => s.container === surface && !all.includes(s)));
    for (const s of all) {
      this.ctx.pictures?.forget(s);
      if (s.ownsPixels) this.memory.release(s.pixels, s.pitch * s.height);
    }
    if (owner.primary === surface) owner.primary = null;
  };
}

/** QueryInterface(this, iid, out) */
export function queryDirectDraw(ctx: Context, object: DirectDraw, current: number): number {
  const { emu } = ctx, iid = emu.memory.readU32(emu.readArg(1)), out = emu.readArg(2);
  const version = iid === IID_IUNKNOWN ? current : DDRAW_VERSIONS[iid];
  if (!out) return DDERR_INVALIDPARAMS;
  // Other versions of IDirect3D are missing; without them programs take their software path
  const address = version ? addressOf(ctx.directDraws, object, version) : iid === IID_IDIRECT3D3 ? ctx.direct3dOf(object) : 0;
  emu.memory.writeU32(out, address);
  if (!address) return E_NOINTERFACE;
  object.identity.references++;
  return DD_OK;
}

export function directDrawMethods(context: () => Context, factory: () => SurfaceFactory) {
  return (get: () => View<DirectDraw>): ComMethods => {
    const ctx = context();
    const { emu, display } = ctx;
    const { memory } = emu;
    const extended = (): boolean => get().version >= EXTENDED_DESC_VERSION;
    const currentMode = () => ({
      width: display.width, height: display.height, pitch: pitchFor(display.width, display.bpp), format: defaultFormat(display.bpp), isMode: true,
    });

    const writeCaps = (address: number, hardware: boolean): void => {
      const size = memory.readU32(address);
      memory.fill(address + 4, size - 4, 0);
      const set = (offset: number, value: number): void => { if (offset + 4 <= size) memory.writeU32(address + offset, value); };
      set(CAPS.all, (DDCAPS_SUPPORTED | DDCAPS_CANBLTSYSMEM) >>> 0);
      set(CAPS.colorKey, DDCKEYCAPS_SUPPORTED);
      set(CAPS.effects, DDFXCAPS_SUPPORTED);
      set(CAPS.palette, DDPCAPS_SUPPORTED);
      for (const rop of [ROP_SRCCOPY, ROP_BLACKNESS, ROP_WHITENESS]) {
        const offset = CAPS.rops + (rop >> 5) * 4;
        if (offset + 4 <= size) set(offset, (memory.readU32(address + offset) | (1 << (rop & 31))) >>> 0);
      }
      set(CAPS.surface, DDSCAPS_BACKBUFFER | DDSCAPS_COMPLEX | DDSCAPS_FLIP | DDSCAPS_FRONTBUFFER | DDSCAPS_OFFSCREENPLAIN
        | DDSCAPS_PALETTE | DDSCAPS_PRIMARYSURFACE | DDSCAPS_SYSTEMMEMORY | DDSCAPS_VIDEOMEMORY | DDSCAPS_VISIBLE
        | DDSCAPS_TEXTURE | DDSCAPS_MIPMAP | DDSCAPS_ZBUFFER | DDSCAPS_3DDEVICE);
      if (hardware) { set(CAPS.videoTotal, VIDEO_MEMORY); set(CAPS.videoFree, VIDEO_MEMORY); }
    };

    const enumDisplayModes = (): number => { // EnumDisplayModes(this, flags, filter, context, callback)
      const filterAddress = emu.readArg(2), context = emu.readArg(3), callback = emu.readArg(4);
      if (!callback) return DDERR_INVALIDPARAMS;
      const filter = filterAddress ? readSurfaceDesc(memory, filterAddress) : null;
      const depth = filter?.formatAddress ? readPixelFormat(memory, filter.formatAddress)?.bpp : undefined;
      const desc = emu.allocHeap(descSize(true));
      for (const [width, height] of MODES) {
        for (const bpp of MODE_DEPTHS) {
          if ((filter?.width ?? width) !== width || (filter?.height ?? height) !== height || (depth ?? bpp) !== bpp) continue;
          memory.writeU32(desc, descSize(extended()));
          writeSurfaceDesc(memory, desc, extended(), { width, height, pitch: pitchFor(width, bpp), format: defaultFormat(bpp), isMode: true });
          if (emu.callCallback(callback, [desc, context]) === DDENUMRET_CANCEL) return DD_OK;
        }
      }
      return DD_OK;
    };

    const waitForVerticalBlank = (): number | undefined => { // WaitForVerticalBlank(this, flags, event)
      const phase = performance.now() % FRAME_MS;
      const delay = emu.readArg(1) & DDWAITVB_BLOCKEND || !display.inVerticalBlank() ? FRAME_MS - phase : 0;
      return display.waitThen(delay, () => DD_OK, DDRAW_ARGS[22] * 4);
    };

    return {
      0: () => queryDirectDraw(ctx, get().object, get().version),
      1: () => ++get().object.identity.references,
      2: () => {
        const { identity } = get().object;
        identity.references = Math.max(0, identity.references - 1);
        if (!identity.references) display.restoreMode();
        return identity.references;
      },
      3: () => DD_OK, // Compact
      4: () => { // CreateClipper(this, flags, out, outer)
        memory.writeU32(emu.readArg(2), ctx.clippers.create({ hwnd: 0, rects: null, references: 1 }));
        return DD_OK;
      },
      5: () => { // CreatePalette(this, caps, entries, out, outer)
        memory.writeU32(emu.readArg(3), createPalette(ctx, emu.readArg(1), emu.readArg(2)));
        return DD_OK;
      },
      6: () => factory().create(get().object, get().version, emu.readArg(1), emu.readArg(2)),
      8: enumDisplayModes,
      10: () => DD_OK, // FlipToGDISurface
      11: () => { // GetCaps(this, driver, emulation)
        if (emu.readArg(1)) writeCaps(emu.readArg(1), true);
        if (emu.readArg(2)) writeCaps(emu.readArg(2), false);
        return DD_OK;
      },
      12: () => { writeSurfaceDesc(memory, emu.readArg(1), extended(), currentMode()); return DD_OK; },
      13: () => { memory.writeU32(emu.readArg(1), 0); return DD_OK; }, // GetFourCCCodes
      14: () => { // GetGDISurface(this, out)
        const { primary } = get().object;
        if (!primary) return DDERR_NOTFOUND;
        primary.identity.references++;
        memory.writeU32(emu.readArg(1), addressOf(ctx.surfaces, primary, get().version));
        return DD_OK;
      },
      15: () => { memory.writeU32(emu.readArg(1), REFRESH_RATE); return DD_OK; },
      16: () => { memory.writeU32(emu.readArg(1), display.scanLine()); return DD_OK; },
      17: () => { memory.writeU32(emu.readArg(1), display.inVerticalBlank() ? 1 : 0); return DD_OK; },
      18: () => DD_OK, // Initialize
      19: () => { display.restoreMode(); return DD_OK; },
      20: () => { // SetCooperativeLevel(this, hwnd, flags)
        const given = emu.readArg(1), flags = emu.readArg(2);
        if (flags & DDSCL_SETFOCUSWINDOW) { display.focusWindow = given; return DD_OK; }
        // The focus window stands for the device window that DirectDraw would put over the screen
        const hwnd = flags & DDSCL_CREATEDEVICEWINDOW ? display.focusWindow : given;
        if (flags & DDSCL_EXCLUSIVE && !hwnd) return flags & DDSCL_CREATEDEVICEWINDOW ? DDERR_NOFOCUSWINDOW : DDERR_INVALIDPARAMS;
        display.setCooperativeLevel(hwnd, flags);
        return DD_OK;
      },
      [SET_DISPLAY_MODE]: () => {
        const width = emu.readArg(1), height = emu.readArg(2), bpp = emu.readArg(3);
        if (!SUPPORTED_DEPTHS.includes(bpp) || !width || !height) return DDERR_INVALIDMODE;
        display.setMode(width, height, bpp);
        return DD_OK;
      },
      22: waitForVerticalBlank,
      23: () => { // GetAvailableVidMem(this, caps, total, free)
        for (const out of [emu.readArg(2), emu.readArg(3)]) if (out) memory.writeU32(out, VIDEO_MEMORY);
        return DD_OK;
      },
      25: () => DD_OK, // RestoreAllSurfaces
      27: () => { // GetDeviceIdentifier(this, identifier, flags)
        const at = emu.readArg(1), size = get().version >= LEVELED_IDENTIFIER_VERSION ? IDENTIFIER.size : IDENTIFIER.size - 4;
        if (!at) return DDERR_INVALIDPARAMS;
        memory.fill(at, size, 0);
        memory.writeCString(at, DRIVER_FILE);
        memory.writeCString(at + IDENTIFIER.description, DRIVER_DESCRIPTION);
        memory.writeU32(at + IDENTIFIER.version + 4, DRIVER_VERSION);
        return DD_OK;
      },
      26: () => (display.fullscreen ? DD_OK : DDERR_NOEXCLUSIVEMODE), // TestCooperativeLevel
    };
  };
}
