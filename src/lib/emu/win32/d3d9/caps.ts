import type { Emulator } from '../../emulator';
import { D3DDEVTYPE_HAL, SIZEOF_D3DCAPS9 } from './constants';

const MAX_TEXTURE_SIZE = 4096, MAX_VOLUME_EXTENT = 256, MAX_TEXTURE_REPEAT = 8192;
const FILTER_CAPS = 0x100 | 0x200 | 0x10000 | 0x20000 | 0x1000000 | 0x2000000; // nearest and linear, also between mipmaps
const ADDRESS_CAPS = 0x1 | 0x2 | 0x4 | 0x20; // wrap, mirror, clamp, independent for u and v
const ALL_BLENDS = 0x3FFF, ALL_COMPARISONS = 0xFF;
const GUARD_BAND = 32768, MAX_VERTEX_W = 1e10;
const SHADER_MODEL_2_VERTEX = 0xFFFE0200, SHADER_MODEL_2_PIXEL = 0xFFFF0200;
const VERTEX_CONSTANTS = 256;

/** Fields of a D3DCAPS9 that are not zero, by offset */
const CAPS: [offset: number, value: number][] = [
  [0, D3DDEVTYPE_HAL],
  [12, 0x20000 | 0x10000000 | 0x20000000 | 0x40000000], // full screen gamma, managed resources, dynamic textures, automatic mipmaps
  [16, 0x20 | 0x100 | 0x200],                           // alpha with discard, copies to video and to system memory
  [20, (0x1 | 0x80000000) >>> 0],                       // present at every frame or at once
  [24, 0x1],                                            // colored cursors
  [28, 0x10 | 0x20 | 0x40 | 0x80 | 0x200 | 0x400 | 0x800 | 0x8000 | 0x10000 | 0x80000 | 0x100000], // drawing in hardware from any memory
  [32, 0x2 | 0x10 | 0x20 | 0x40 | 0x80 | 0x800 | 0x20000], // depth mask, culling, color masks, blend operations, separate alpha
  [36, 0x10 | 0x80 | 0x100 | 0x200000 | 0x1000000 | 0x2000000 | 0x4000000], // depth test, fog, scissor, depth bias
  [40, ALL_COMPARISONS], [44, ALL_BLENDS], [48, ALL_BLENDS], [52, ALL_COMPARISONS],
  [56, 0x8 | 0x200 | 0x4000 | 0x80000],                 // gouraud: color, specular, alpha, fog
  [60, 0x1 | 0x4 | 0x400 | 0x800 | 0x2000 | 0x4000 | 0x8000 | 0x10000], // projected, cube, volume; mipmaps for all
  [64, FILTER_CAPS], [68, FILTER_CAPS], [72, FILTER_CAPS], [76, ADDRESS_CAPS], [80, ADDRESS_CAPS],
  [84, 0x1 | 0x2 | 0x4 | 0x8 | 0x10],
  [88, MAX_TEXTURE_SIZE], [92, MAX_TEXTURE_SIZE], [96, MAX_VOLUME_EXTENT], [100, MAX_TEXTURE_REPEAT], [104, MAX_TEXTURE_SIZE], [108, 1],
  [136, 0x1FF],                                         // all stencil operations, on both sides
  [140, 8 | 0x100000],                                  // eight texture coordinates, point size in the vertex
  [144, 0x3FFFFFF & ~(0x200000 | 0x400000)],            // all texture operations but bump mapping
  [148, 8], [152, 8],
  [156, 0x1 | 0x2 | 0x8 | 0x10 | 0x20 | 0x100], [160, 8], [168, 4],
  [180, 0xFFFFF], [184, 0xFFFFFF], [188, 16], [192, 255],
  [196, SHADER_MODEL_2_VERTEX], [200, VERTEX_CONSTANTS], [204, SHADER_MODEL_2_PIXEL],
  [212, 0x1 | 0x10],                                    // offsets into streams, copies from textures
  [232, 1], [236, 0x3FF & ~(0x40 | 0x80)], [240, 1], [244, 0x100 | 0x200 | 0x1000000 | 0x2000000],
  [252, 0], [256, 12], [260, 1],                        // vertex shader 2.0: flow control, registers
  [272, 12], [280, 96],                                 // pixel shader 2.0: registers, instructions
  [288, 0xFFFF], [292, 0xFFFF],
];
const FLOAT_CAPS: [offset: number, value: number][] = [
  [112, MAX_VERTEX_W], [116, -GUARD_BAND], [120, -GUARD_BAND], [124, GUARD_BAND], [128, GUARD_BAND], [176, 64], [208, 8],
];

export function writeCaps(memory: Emulator['memory'], address: number): void {
  const bytes = new Uint8Array(SIZEOF_D3DCAPS9), view = new DataView(bytes.buffer);
  for (const [offset, value] of CAPS) view.setUint32(offset, value, true);
  for (const [offset, value] of FLOAT_CAPS) view.setFloat32(offset, value, true);
  memory.copyFrom(address, bytes);
}
