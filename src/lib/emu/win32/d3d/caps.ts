import type { Emulator } from '../../emulator';
import { DEVICE_DESC as D } from './constants';
import { SUPPORTED_OPERATIONS } from './gpu-shader';
import { toBits } from './vertices';

const DESC_FLAGS = 0x7FF; // all fields hold something
const COLOR_RGB = 2;
const DEVICE_CAPS = 0x1 | 0x40 | 0x80 | 0x100 | 0x200 | 0x400 | 0x800 | 0x1000 | 0x2000; // vertices and textures in any memory, DrawPrimitive
const TRANSFORM_CLIP = 1;
const LIGHTING_RGB = 1;
const PRIMITIVE_CAPS = [
  0x2 | 0x10 | 0x20 | 0x40,       // depth mask; culling either way or not at all
  0x1 | 0x10 | 0x20 | 0x80,       // dither, depth test, subpixel, vertex fog
  0xFF, 0x1FFF, 0x1FFF, 0xFF,     // all depth comparisons, blend factors and alpha comparisons
  0x2 | 0x8 | 0x200 | 0x1000 | 0x4000 | 0x80000, // flat and gouraud: color, specular, alpha; gouraud fog
  0x1 | 0x4 | 0x8,                // perspective, alpha, color key; any size
  0x1 | 0x2 | 0x100 | 0x200 | 0x1000000 | 0x2000000, // nearest and linear
  0x1 | 0x2 | 0x4 | 0x8 | 0x40 | 0x80, // decal, modulate, both with alpha, copy, add
  0x1 | 0x2 | 0x4 | 0x8 | 0x10,   // wrap, mirror, clamp, border, separate for u and v
];
const GPU_RASTER_CAPS = 0x100 | 0x2000 | 0x4000 | 0x20000 | 0x100000; // fog by pixel and by w, bias of mipmaps and depth, anisotropy
const GPU_FILTER_CAPS = 0x4 | 0x8 | 0x10 | 0x20 | 0x400 | 0x10000 | 0x20000 | 0x4000000; // mipmaps, anisotropy
const GPU_CAPS: Record<number, number> = { 1: GPU_RASTER_CAPS, 7: GPU_FILTER_CAPS };
const STENCIL_CAPS = 0xFF, MAX_ANISOTROPY = 16, GUARD_BAND = 32768, GPU_STAGES = 8;
const DEPTHS_16_32 = 0x400 | 0x100, DEPTH_16 = 0x400, DEPTHS_16_24_32 = 0x400 | 0x200 | 0x100;
const MAX_TEXTURE_SIZE = 2048;
const TEXTURE_OPERATIONS = 0x3FFF;
const GPU_OPERATIONS = SUPPORTED_OPERATIONS.reduce((bits, operation) => bits | (1 << (operation - 1)), 0) >>> 0;

/** Fill a D3DDEVICEDESC, as far as the program's structure goes */
export function writeDeviceDesc(memory: Emulator['memory'], address: number, gpu: boolean): void {
  const stated = memory.readU32(address);
  const size = stated >= D.sizeDx5 && stated <= D.size ? stated : D.size;
  memory.fill(address, size, 0);
  const set = (offset: number, value: number): void => { if (offset + 4 <= size) memory.writeU32(address + offset, value); };
  const values: [number, number][] = [
    [0, size], [D.flags, DESC_FLAGS], [D.colorModel, COLOR_RGB], [D.deviceCaps, DEVICE_CAPS],
    [D.transform, 8], [D.transform + 4, TRANSFORM_CLIP], [D.clipping, 1], [D.lighting, 16], [D.lighting + 8, LIGHTING_RGB],
    [D.renderDepths, DEPTHS_16_32], [D.depthDepths, gpu ? DEPTHS_16_24_32 : DEPTH_16],
    [D.minTextureWidth, 1], [D.minTextureHeight, 1], [D.maxTextureWidth, MAX_TEXTURE_SIZE], [D.maxTextureHeight, MAX_TEXTURE_SIZE],
    [D.fvfCaps, gpu ? GPU_STAGES : 1], [D.textureOps, gpu ? GPU_OPERATIONS : TEXTURE_OPERATIONS],
    [D.textureStages, gpu ? GPU_STAGES | (GPU_STAGES << 16) : 1 | (1 << 16)],
    [D.maxTextureRepeat, MAX_TEXTURE_SIZE], [D.maxAspectRatio, MAX_TEXTURE_SIZE],
  ];
  if (gpu) values.push([D.maxAnisotropy, MAX_ANISOTROPY], [D.stencilCaps, STENCIL_CAPS], ...[-1, -1, 1, 1].map((sign, i): [number, number] => [D.guardBand + i * 4, toBits(sign * GUARD_BAND)]));
  for (const base of [D.lines, D.triangles]) {
    values.push([base, D.primitive], ...PRIMITIVE_CAPS.map((caps, i): [number, number] => [base + 4 + i * 4, caps | (gpu ? GPU_CAPS[i] ?? 0 : 0)]));
  }
  for (const [offset, value] of values) set(offset, value);
}

export const newDeviceDesc = (emu: Emulator, gpu: boolean): number => {
  const address = emu.allocHeap(D.size);
  emu.memory.writeU32(address, D.size);
  writeDeviceDesc(emu.memory, address, gpu);
  return address;
};
