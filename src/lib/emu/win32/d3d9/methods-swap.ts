import { ComClass } from '../com-class';
import type { ComMethods } from '../com-object';
import { E_NOINTERFACE } from '../ddraw/constants';
import { REFRESH_RATE } from '../ddraw/constants';
import { writeCaps } from './caps';
import { D3DDEVTYPE_HAL, D3DERR_INVALIDCALL, D3DFMT, D3D_OK } from './constants';
import type { Device } from './device';
import type { Rectangle } from './device-state';

const VIDEO_MEMORY = 256 * 1024 * 1024;
const SIZEOF_GAMMA_RAMP = 1536, RAMP_ENTRIES = 256;
const SWAP_CHAIN_ARGS = [3, 1, 1, 6, 2, 4, 2, 2, 2, 2];

/** Methods of IDirect3DDevice9 for the device as a whole, the swap chain and the pointer */
export function swapMethods(device: Device): ComMethods {
  const { emu, renderer, display } = device, { memory } = emu;
  const args = (...indices: number[]): number[] => indices.map(i => emu.readArg(i));
  const give = (address: number, values: number[]): number => {
    if (!address) return D3DERR_INVALIDCALL;
    values.forEach((value, i) => memory.writeU32(address + i * 4, value));
    return D3D_OK;
  };
  const ramp = new Uint8Array(new Uint16Array(3 * RAMP_ENTRIES).map((_, i) => (i % RAMP_ENTRIES) * 257).buffer);
  let cursorShown = false;

  const area = (address: number): Rectangle | null => {
    if (!address) return null;
    const [left, top, right, bottom] = [0, 4, 8, 12].map(offset => memory.readU32(address + offset) | 0);
    return { x: left, y: top, width: right - left, height: bottom - top };
  };
  const present = (source: number, dest: number, stackArgs: number): number | undefined => {
    const { width, height } = device.backBuffer.level;
    renderer.show(device.backBuffer, area(source) ?? { x: 0, y: 0, width, height }, area(dest));
    return display.waitThen(display.flipDelay(), () => { display.noteFlip(); return D3D_OK; }, stackArgs * 4);
  };
  const giveBackBuffer = (index: number, out: number): number => {
    if (index >= device.parameters[3]) return D3DERR_INVALIDCALL;
    device.backBuffer.texture.references++;
    return give(out, [device.backBuffer.address]);
  };
  const giveMode = (out: number): number => give(out, [emu.screenWidth, emu.screenHeight, REFRESH_RATE, D3DFMT.X8R8G8B8]);
  const giveRaster = (out: number): number => give(out, [display.inVerticalBlank() ? 1 : 0, Math.min(display.scanLine(), display.height - 1)]);
  const giveDevice = (out: number): number => { device.references++; return give(out, [device.address]); };

  const chain = { references: 1 };
  let chainAddress = 0;
  const chainMethods = (): ComMethods => ({
    0: () => E_NOINTERFACE, 1: () => ++chain.references, 2: () => (chain.references = Math.max(0, chain.references - 1)),
    3: () => present(emu.readArg(1), emu.readArg(2), SWAP_CHAIN_ARGS[3]),
    4: () => D3DERR_INVALIDCALL,
    5: () => giveBackBuffer(emu.readArg(1), emu.readArg(3)),
    6: () => giveRaster(emu.readArg(1)), 7: () => giveMode(emu.readArg(1)), 8: () => giveDevice(emu.readArg(1)),
    9: () => give(emu.readArg(1), device.parameters),
  });

  return {
    0: () => { if (emu.readArg(2)) memory.writeU32(emu.readArg(2), 0); return E_NOINTERFACE; },
    1: () => ++device.references,
    2: () => {
      if (device.references > 0 && --device.references === 0) device.finish();
      return device.references;
    },
    3: () => D3D_OK, // TestCooperativeLevel
    4: () => VIDEO_MEMORY, 5: () => D3D_OK,
    6: () => give(emu.readArg(1), [device.creation.direct3d]),
    7: () => { if (!emu.readArg(1)) return D3DERR_INVALIDCALL; writeCaps(memory, emu.readArg(1)); return D3D_OK; },
    8: () => giveMode(emu.readArg(2)),
    9: () => give(emu.readArg(1), [0, D3DDEVTYPE_HAL, device.creation.window, device.creation.behavior]),
    10: () => D3D_OK, 11: () => 0, // SetCursorProperties, SetCursorPosition
    12: () => { const before = cursorShown; cursorShown = emu.readArg(1) !== 0; return before ? 1 : 0; },
    13: () => D3DERR_INVALIDCALL, // CreateAdditionalSwapChain
    14: () => { // GetSwapChain(this, index, chain)
      if (emu.readArg(1)) return D3DERR_INVALIDCALL;
      chainAddress ||= new ComClass(emu, 'IDirect3DSwapChain9', SWAP_CHAIN_ARGS, chainMethods).create(chain);
      chain.references++;
      return give(emu.readArg(2), [chainAddress]);
    },
    15: () => 1,
    16: () => (emu.readArg(1) && device.configure(emu.readArg(1)) ? D3D_OK : D3DERR_INVALIDCALL),
    17: () => present(emu.readArg(1), emu.readArg(2), 5),
    18: () => giveBackBuffer(emu.readArg(2), emu.readArg(4)),
    19: () => giveRaster(emu.readArg(2)),
    20: () => D3D_OK,
    21: () => { ramp.set(memory.slice(emu.readArg(3), SIZEOF_GAMMA_RAMP)); return 0; },
    22: () => { const [, out] = args(1, 2); if (out) memory.copyFrom(out, ramp); return 0; },
  };
}
