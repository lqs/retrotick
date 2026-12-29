import { Usage } from './shader-glsl';
import type { Counted, GL } from './resources';

/** D3DVERTEXELEMENT9 */
export interface VertexElement { stream: number; offset: number; type: number; usage: number; usageIndex: number }

export interface VertexLayout extends Counted { elements: VertexElement[] }

const STREAM_END = 0xFF, SIZEOF_ELEMENT = 8, MAX_ELEMENTS = 64;

/** D3DDECLTYPE */
const Type = { float1: 0, float2: 1, float3: 2, float4: 3, color: 4 } as const;
export const isColor = (type: number): boolean => type === Type.color;

/** Components, WebGL type and whether integers become fractions, by D3DDECLTYPE */
export function attributeFormat(gl: GL, type: number): [size: number, type: number, normalized: boolean] {
  switch (type) {
    case 0: case 1: case 2: case 3: return [type + 1, gl.FLOAT, false];
    case 4: case 8: return [4, gl.UNSIGNED_BYTE, true];
    case 5: return [4, gl.UNSIGNED_BYTE, false];
    case 6: return [2, gl.SHORT, false];
    case 7: return [4, gl.SHORT, false];
    case 9: return [2, gl.SHORT, true];
    case 10: return [4, gl.SHORT, true];
    case 11: return [2, gl.UNSIGNED_SHORT, true];
    case 12: return [4, gl.UNSIGNED_SHORT, true];
    case 13: return [4, gl.UNSIGNED_INT_2_10_10_10_REV, false];
    case 14: return [4, gl.INT_2_10_10_10_REV, true];
    case 15: return [2, gl.HALF_FLOAT, false];
    case 16: return [4, gl.HALF_FLOAT, false];
  }
  return [4, gl.FLOAT, false];
}

export function readElements(memory: { readU8(a: number): number; readU16(a: number): number }, address: number): VertexElement[] {
  const elements: VertexElement[] = [];
  for (let i = 0; i < MAX_ELEMENTS; i++) {
    const at = address + i * SIZEOF_ELEMENT, stream = memory.readU16(at);
    if (stream === STREAM_END) break;
    elements.push({ stream, offset: memory.readU16(at + 2), type: memory.readU8(at + 4), usage: memory.readU8(at + 6), usageIndex: memory.readU8(at + 7) });
  }
  return elements;
}

export function writeElements(memory: { writeU8(a: number, v: number): void; writeU16(a: number, v: number): void }, address: number, elements: VertexElement[]): void {
  const end: VertexElement = { stream: STREAM_END, offset: 0, type: 17, usage: 0, usageIndex: 0 };
  [...elements, end].forEach((e, i) => {
    const at = address + i * SIZEOF_ELEMENT;
    memory.writeU16(at, e.stream); memory.writeU16(at + 2, e.offset);
    [e.type, 0, e.usage, e.usageIndex].forEach((v, k) => memory.writeU8(at + 4 + k, v));
  });
}

const FVF_POSITION_MASK = 0x400E, FVF_XYZRHW = 0x4, FVF_XYZW = 0x4002, FVF_NORMAL = 0x10, FVF_PSIZE = 0x20, FVF_DIFFUSE = 0x40, FVF_SPECULAR = 0x80;
/** Components of the coordinates by the two bits of D3DFVF_TEXCOORDSIZEn */
const TEXCOORD_TYPES = [Type.float2, Type.float3, Type.float4, Type.float1];

/** The elements that a flexible vertex format stands for */
export function elementsOfFvf(fvf: number): VertexElement[] {
  const elements: VertexElement[] = [];
  let offset = 0;
  const add = (type: number, usage: number, usageIndex = 0): void => {
    elements.push({ stream: 0, offset, type, usage, usageIndex });
    offset += type === Type.color ? 4 : (type + 1) * 4;
  };
  const position = fvf & FVF_POSITION_MASK;
  if (position === FVF_XYZRHW) add(Type.float4, Usage.positionT);
  else if (position) add(position === FVF_XYZW ? Type.float4 : Type.float3, Usage.position);
  if (position > FVF_XYZRHW && position !== FVF_XYZW) offset += ((position - FVF_XYZRHW) / 2) * 4; // blend weights
  if (fvf & FVF_NORMAL) add(Type.float3, Usage.normal);
  if (fvf & FVF_PSIZE) add(Type.float1, Usage.pointSize);
  if (fvf & FVF_DIFFUSE) add(Type.color, Usage.color, 0);
  if (fvf & FVF_SPECULAR) add(Type.color, Usage.color, 1);
  for (let i = 0; i < ((fvf >> 8) & 15); i++) add(TEXCOORD_TYPES[(fvf >>> (16 + i * 2)) & 3], Usage.texcoord, i);
  return elements;
}
