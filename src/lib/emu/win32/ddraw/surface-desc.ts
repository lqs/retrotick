import type { Emulator } from '../../emulator';
import {
  DDPF_ALPHAPIXELS, DDPF_STENCILBUFFER, DDPF_PALETTEINDEXED8, DDPF_RGB, DDPF_ZBUFFER, DDSD_BACKBUFFERCOUNT, DDSD_CAPS, DDSD_CKDESTBLT, DDSD_CKSRCBLT, DDSD_HEIGHT, DDSD_LPSURFACE,
  DDSD_MIPMAPCOUNT, DDSD_PITCH, DDSD_PIXELFORMAT, DDSD_REFRESHRATE, DDSD_WIDTH, DDSD_ZBUFFERBITDEPTH, REFRESH_RATE,
} from './constants';
import { defaultFormat, depthFormat, type PixelFormat } from './pixels';

type Memory = Emulator['memory'];

export const SIZEOF_DDSURFACEDESC = 108;
const SIZEOF_DDSURFACEDESC2 = 124;
export const SIZEOF_DDPIXELFORMAT = 32;
const OFFSET = {
  flags: 4, height: 8, width: 12, pitch: 16, backBuffers: 20, refreshRate: 24,
  pixels: 36, destKey: 48, sourceKey: 64, format: 72, caps: 104,
};

export interface SurfaceDesc {
  width: number; height: number; pitch: number; format: PixelFormat;
  pixels?: number; caps?: number; sourceKey?: number; destKey?: number; isMode?: boolean; mipLevels?: number;
}

export const descSize = (extended: boolean): number => (extended ? SIZEOF_DDSURFACEDESC2 : SIZEOF_DDSURFACEDESC);
export const pitchFor = (width: number, bpp: number): number => (width * (bpp >> 3) + 3) & ~3;

export function writePixelFormat(memory: Memory, address: number, format: PixelFormat): void {
  if (format.depth) {
    const { bpp, stencil = 0 } = format, mask = stencil ? 2 ** (bpp - stencil) - 1 : 2 ** bpp - 1;
    [SIZEOF_DDPIXELFORMAT, DDPF_ZBUFFER | (stencil ? DDPF_STENCILBUFFER : 0), 0, bpp, stencil, mask, stencil ? (0xFF << 24) >>> 0 : 0, 0]
      .forEach((value, i) => memory.writeU32(address + i * 4, value));
    return;
  }
  const flags = DDPF_RGB | (format.bpp === 8 ? DDPF_PALETTEINDEXED8 : 0) | (format.a ? DDPF_ALPHAPIXELS : 0);
  [SIZEOF_DDPIXELFORMAT, flags, 0, format.bpp, format.r, format.g, format.b, format.a]
    .forEach((value, i) => memory.writeU32(address + i * 4, value));
}

/** Undefined when the format is none we have */
export function readPixelFormat(memory: Memory, address: number): PixelFormat | undefined {
  const flags = memory.readU32(address + 4), bpp = memory.readU32(address + 12);
  if (flags & DDPF_ZBUFFER) {
    const stencil = flags & DDPF_STENCILBUFFER ? memory.readU32(address + 16) : 0;
    return (bpp === 16 && !stencil) || (bpp === 32 && [0, 8].includes(stencil)) ? depthFormat(bpp, stencil) : undefined;
  }
  if (flags & DDPF_PALETTEINDEXED8) return defaultFormat(8);
  if (!(flags & DDPF_RGB) || ![16, 24, 32].includes(bpp)) return undefined;
  const [r, g, b, a] = [16, 20, 24, 28].map(offset => memory.readU32(address + offset));
  return { bpp, r, g, b, a: flags & DDPF_ALPHAPIXELS ? a : 0 };
}

export function writeSurfaceDesc(memory: Memory, address: number, extended: boolean, desc: SurfaceDesc): void {
  // Programs state which structure they pass; some leave it out
  const stated = memory.readU32(address);
  const size = stated === SIZEOF_DDSURFACEDESC || stated === SIZEOF_DDSURFACEDESC2 ? stated : descSize(extended);
  memory.fill(address, size, 0);
  let flags = DDSD_HEIGHT | DDSD_WIDTH | DDSD_PITCH | DDSD_PIXELFORMAT;
  memory.writeU32(address, size);
  memory.writeU32(address + OFFSET.height, desc.height);
  memory.writeU32(address + OFFSET.width, desc.width);
  memory.writeU32(address + OFFSET.pitch, desc.pitch);
  writePixelFormat(memory, address + OFFSET.format, desc.format);
  if (desc.caps !== undefined) { flags |= DDSD_CAPS; memory.writeU32(address + OFFSET.caps, desc.caps); }
  if (desc.pixels !== undefined) { flags |= DDSD_LPSURFACE; memory.writeU32(address + OFFSET.pixels, desc.pixels); }
  if (desc.mipLevels) { flags |= DDSD_MIPMAPCOUNT; memory.writeU32(address + OFFSET.refreshRate, desc.mipLevels); }
  if (desc.isMode) { flags |= DDSD_REFRESHRATE; memory.writeU32(address + OFFSET.refreshRate, REFRESH_RATE); }
  for (const [flag, offset, key] of [[DDSD_CKDESTBLT, OFFSET.destKey, desc.destKey], [DDSD_CKSRCBLT, OFFSET.sourceKey, desc.sourceKey]] as const) {
    if (key === undefined) continue;
    flags |= flag;
    memory.writeU32(address + offset, key);
    memory.writeU32(address + offset + 4, key);
  }
  memory.writeU32(address + OFFSET.flags, flags);
}

/** What a program asks for; a field is undefined when its flag is not set */
export function readSurfaceDesc(memory: Memory, address: number) {
  const flags = memory.readU32(address + OFFSET.flags);
  const field = (flag: number, offset: number): number | undefined =>
    (flags & flag ? memory.readU32(address + offset) : undefined);
  return {
    width: field(DDSD_WIDTH, OFFSET.width), height: field(DDSD_HEIGHT, OFFSET.height),
    pitch: field(DDSD_PITCH, OFFSET.pitch), pixels: field(DDSD_LPSURFACE, OFFSET.pixels),
    caps: field(DDSD_CAPS, OFFSET.caps) ?? 0, backBuffers: field(DDSD_BACKBUFFERCOUNT, OFFSET.backBuffers) ?? 0,
    mipLevels: field(DDSD_MIPMAPCOUNT, OFFSET.refreshRate), depthBits: field(DDSD_ZBUFFERBITDEPTH, OFFSET.refreshRate),
    sourceKey: field(DDSD_CKSRCBLT, OFFSET.sourceKey), destKey: field(DDSD_CKDESTBLT, OFFSET.destKey),
    formatAddress: flags & DDSD_PIXELFORMAT ? address + OFFSET.format : 0,
  };
}

