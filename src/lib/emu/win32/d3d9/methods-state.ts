import type { ComMethods } from '../com-object';
import { D3DERR_INVALIDCALL, D3D_OK } from './constants';
import type { Device } from './device';
import {
  bitsToFloat, createBlock, INT_CONSTANTS, isRenderState, isSamplerState, isStageState, Kind, PIXEL_CONSTANTS, SAMPLERS, samplerSlot,
  SIZEOF_LIGHT, SIZEOF_MATERIAL, STAGES, stageSlot, StateBlock, STREAMS, VERTEX_CONSTANTS, type Shader,
} from './device-state';
import { parseShader } from './shader-parse';
import { readElements } from './vertex-format';

const MATRIX_BYTES = 64, TOKEN_BYTES = 4;

/** Methods of IDirect3DDevice9 that set and get the state */
export function stateMethods(device: Device): ComMethods {
  const { emu, classes } = device, { memory } = emu;
  const args = (...indices: number[]): number[] => indices.map(i => emu.readArg(i));
  const floats = (address: number, count: number): Float32Array => new Float32Array(memory.slice(address, count * 4).buffer);
  const bytesOf = (values: Float32Array | Int32Array): Uint8Array => new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  const give = (address: number, values: number[]): number => {
    if (!address) return D3DERR_INVALIDCALL;
    values.forEach((value, i) => memory.writeU32(address + i * 4, value));
    return D3D_OK;
  };
  const giveObject = (address: number, object: { address: number; references: number } | null): number => {
    if (object) object.references++;
    return give(address, [object?.address ?? 0]);
  };

  const setConstants = (kind: number, limit: number, components: number, all: () => Float32Array | Int32Array) => (): number => {
    const [first, address, count] = args(1, 2, 3);
    if (!address || first + count > limit) return D3DERR_INVALIDCALL;
    const bytes = memory.slice(address, count * components * 4);
    const values = all() instanceof Float32Array ? new Float32Array(bytes.buffer) : new Int32Array(bytes.buffer);
    if (device.recording) for (let i = 0; i < count; i++) device.set(kind, first + i, values.slice(i * components, (i + 1) * components));
    else if (count) device.state.write(kind, first, values);
    return D3D_OK;
  };
  const getConstants = (limit: number, components: number, all: () => Float32Array | Int32Array) => (): number => {
    const [first, address, count] = args(1, 2, 3);
    if (!address || first + count > limit) return D3DERR_INVALIDCALL;
    memory.copyFrom(address, bytesOf(all().subarray(first * components, (first + count) * components)));
    return D3D_OK;
  };
  const createShader = (isPixel: boolean) => (): number => {
    const [code, out] = args(1, 2);
    if (!code || !out) return D3DERR_INVALIDCALL;
    const parsed = parseShader(i => memory.readU32(code + i * TOKEN_BYTES));
    if (parsed.isPixel !== isPixel) return D3DERR_INVALIDCALL;
    const shader: Shader = { address: 0, references: 1, holds: 0, id: device.nextShader++, parsed, tokens: memory.slice(code, parsed.length * TOKEN_BYTES) };
    shader.address = (isPixel ? classes.pixelShader : classes.vertexShader).create(shader);
    return give(out, [shader.address]);
  };

  return {
    44: () => { device.set(Kind.transform, emu.readArg(1), floats(emu.readArg(2), 16)); return D3D_OK; },
    45: () => { memory.copyFrom(emu.readArg(2), bytesOf(device.state.transform(emu.readArg(1)))); return D3D_OK; },
    46: () => { // MultiplyTransform(this, state, matrix)
      const m = floats(emu.readArg(2), MATRIX_BYTES / 4), old = device.state.transform(emu.readArg(1)), out = new Float32Array(16);
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += m[r * 4 + k] * old[k * 4 + c];
      device.set(Kind.transform, emu.readArg(1), out);
      return D3D_OK;
    },
    47: () => { // SetViewport(this, viewport)
      const at = emu.readArg(1);
      if (!at) return D3DERR_INVALIDCALL;
      const [x, y, width, height, near, far] = [0, 1, 2, 3, 4, 5].map(i => memory.readU32(at + i * 4));
      device.set(Kind.viewport, 0, { x, y, width, height, near: bitsToFloat(near), far: bitsToFloat(far) });
      return D3D_OK;
    },
    48: () => {
      const { x, y, width, height, near, far } = device.state.viewport;
      return give(emu.readArg(1), [x, y, width, height, ...new Uint32Array(Float32Array.of(near, far).buffer)]);
    },
    49: () => { device.set(Kind.material, 0, memory.slice(emu.readArg(1), SIZEOF_MATERIAL)); return D3D_OK; },
    50: () => { memory.copyFrom(emu.readArg(1), device.state.material); return D3D_OK; },
    51: () => { // SetLight(this, index, light)
      const index = emu.readArg(1);
      device.set(Kind.light, index, { bytes: memory.slice(emu.readArg(2), SIZEOF_LIGHT), enabled: device.state.lights[index]?.enabled ?? false });
      return D3D_OK;
    },
    52: () => { const light = device.state.lights[emu.readArg(1)]; if (!light) return D3DERR_INVALIDCALL; memory.copyFrom(emu.readArg(2), light.bytes); return D3D_OK; },
    53: () => { // LightEnable(this, index, enable)
      const [index, enabled] = args(1, 2);
      device.set(Kind.light, index, { bytes: device.state.lights[index]?.bytes ?? defaultLight(), enabled: enabled !== 0 });
      return D3D_OK;
    },
    54: () => give(emu.readArg(2), [device.state.lights[emu.readArg(1)]?.enabled ? 1 : 0]),
    55: () => D3D_OK, 56: () => D3DERR_INVALIDCALL, // clip planes, of which the capabilities report none
    57: () => { const [state, value] = args(1, 2); if (isRenderState(state)) device.set(Kind.render, state, value); return D3D_OK; },
    58: () => (isRenderState(emu.readArg(1)) ? give(emu.readArg(2), [device.state.render[emu.readArg(1)]]) : D3DERR_INVALIDCALL),
    59: () => { // CreateStateBlock(this, type, block)
      const block = createBlock(device.state, emu.readArg(1));
      return give(emu.readArg(2), [block.address = classes.block.create(block)]);
    },
    60: () => { if (device.recording) return D3DERR_INVALIDCALL; device.recording = new StateBlock(); return D3D_OK; },
    61: () => { // EndStateBlock(this, block)
      const block = device.recording;
      if (!block) return D3DERR_INVALIDCALL;
      device.recording = null;
      return give(emu.readArg(1), [block.address = classes.block.create(block)]);
    },
    62: () => D3D_OK, 63: () => D3DERR_INVALIDCALL,
    64: () => giveObject(emu.readArg(2), device.state.textures[emu.readArg(1)] ?? null),
    65: () => { // SetTexture(this, sampler, texture)
      const [index, address] = args(1, 2);
      if (index < SAMPLERS) device.set(Kind.texture, index, classes.texture.get(address) ?? classes.cube.get(address) ?? classes.volume.get(address) ?? null);
      return D3D_OK;
    },
    66: () => { const [i, state, out] = args(1, 2, 3); return i < STAGES && isStageState(state) ? give(out, [device.state.stage(i, state)]) : D3DERR_INVALIDCALL; },
    67: () => { const [i, state, value] = args(1, 2, 3); if (i < STAGES && isStageState(state)) device.set(Kind.stage, stageSlot(i, state), value); return D3D_OK; },
    68: () => { const [i, state, out] = args(1, 2, 3); return i < SAMPLERS && isSamplerState(state) ? give(out, [device.state.sampler(i, state)]) : D3DERR_INVALIDCALL; },
    69: () => { const [i, state, value] = args(1, 2, 3); if (i < SAMPLERS && isSamplerState(state)) device.set(Kind.sampler, samplerSlot(i, state), value); return D3D_OK; },
    70: () => give(emu.readArg(1), [1]), // ValidateDevice: one pass
    75: () => { // SetScissorRect(this, rect)
      const [left, top, right, bottom] = [0, 4, 8, 12].map(offset => memory.readU32(emu.readArg(1) + offset) | 0);
      device.set(Kind.scissor, 0, { x: left, y: top, width: right - left, height: bottom - top });
      return D3D_OK;
    },
    76: () => { const { x, y, width, height } = device.state.scissor; return give(emu.readArg(1), [x, y, x + width, y + height]); },
    77: () => D3D_OK, 78: () => 0, 79: () => D3D_OK,
    86: () => { // CreateVertexDeclaration(this, elements, declaration)
      const layout = { address: 0, references: 1, holds: 0, elements: readElements(memory, emu.readArg(1)) };
      return give(emu.readArg(2), [layout.address = classes.layout.create(layout)]);
    },
    87: () => { device.set(Kind.layout, 0, classes.layout.get(emu.readArg(1)) ?? null); return D3D_OK; },
    88: () => giveObject(emu.readArg(1), device.state.layout),
    89: () => { device.set(Kind.fvf, 0, emu.readArg(1)); if (emu.readArg(1)) device.set(Kind.layout, 0, null); return D3D_OK; },
    90: () => give(emu.readArg(1), [device.state.layout ? 0 : device.state.fvf]),
    91: createShader(false),
    92: () => { device.set(Kind.vertexShader, 0, classes.vertexShader.get(emu.readArg(1)) ?? null); return D3D_OK; },
    93: () => giveObject(emu.readArg(1), device.state.vertexShader),
    94: setConstants(Kind.vertexFloats, VERTEX_CONSTANTS, 4, () => device.state.vertexFloats),
    95: getConstants(VERTEX_CONSTANTS, 4, () => device.state.vertexFloats),
    96: setConstants(Kind.vertexInts, INT_CONSTANTS, 4, () => device.state.vertexInts),
    97: getConstants(INT_CONSTANTS, 4, () => device.state.vertexInts),
    98: setConstants(Kind.vertexBools, INT_CONSTANTS, 1, () => device.state.vertexBools),
    99: getConstants(INT_CONSTANTS, 1, () => device.state.vertexBools),
    100: () => { // SetStreamSource(this, stream, buffer, offset, stride)
      const [index, address, offset, stride] = args(1, 2, 3, 4);
      if (index >= STREAMS) return D3DERR_INVALIDCALL;
      device.set(Kind.stream, index, { buffer: classes.vertexBuffer.get(address) ?? null, offset, stride });
      return D3D_OK;
    },
    101: () => { // GetStreamSource(this, stream, buffer, offset, stride)
      const stream = device.state.streams[emu.readArg(1)];
      if (!stream) return D3DERR_INVALIDCALL;
      give(emu.readArg(3), [stream.offset]);
      give(emu.readArg(4), [stream.stride]);
      return giveObject(emu.readArg(2), stream.buffer);
    },
    102: () => (emu.readArg(2) === 1 ? D3D_OK : D3DERR_INVALIDCALL), 103: () => give(emu.readArg(2), [1]), // stream frequencies: shader model 3
    104: () => { device.set(Kind.indices, 0, classes.indexBuffer.get(emu.readArg(1)) ?? null); return D3D_OK; },
    105: () => giveObject(emu.readArg(1), device.state.indices),
    106: createShader(true),
    107: () => { device.set(Kind.pixelShader, 0, classes.pixelShader.get(emu.readArg(1)) ?? null); return D3D_OK; },
    108: () => giveObject(emu.readArg(1), device.state.pixelShader),
    109: setConstants(Kind.pixelFloats, PIXEL_CONSTANTS, 4, () => device.state.pixelFloats),
    110: getConstants(PIXEL_CONSTANTS, 4, () => device.state.pixelFloats),
    111: setConstants(Kind.pixelInts, INT_CONSTANTS, 4, () => device.state.pixelInts),
    112: getConstants(INT_CONSTANTS, 4, () => device.state.pixelInts),
    113: setConstants(Kind.pixelBools, INT_CONSTANTS, 1, () => device.state.pixelBools),
    114: getConstants(INT_CONSTANTS, 1, () => device.state.pixelBools),
  };
}

/** The light that is switched on without being set: white, along the z axis */
function defaultLight(): Uint8Array {
  const light = new Float32Array(SIZEOF_LIGHT / 4);
  new Uint32Array(light.buffer)[0] = 3;
  light.set([1, 1, 1], 1);
  light[18] = 1;
  return new Uint8Array(light.buffer);
}
