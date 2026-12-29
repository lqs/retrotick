import type { Emulator } from '../../emulator';
import type { WindowInfo } from '../user32/types';
import { ComClass } from '../com-class';
import type { ComMethods } from '../com-object';
import { directDrawOf } from '../ddraw';
import { DDSCL_EXCLUSIVE, DDSCL_NORMAL } from '../ddraw/constants';
import type { Display } from '../ddraw/display';
import { getClientSize } from '../user32/_helpers';
import { D3DFMT, D3DPOOL, D3DUSAGE_DEPTHSTENCIL, D3DUSAGE_RENDERTARGET } from './constants';
import { DeviceState, Kind, StateBlock, type Shader, type Stream } from './device-state';
import { drawMethods } from './methods-draw';
import { resourceMethods } from './methods-resources';
import { stateMethods } from './methods-state';
import { swapMethods } from './methods-swap';
import { objectClasses, type ObjectClasses, type Query } from './objects';
import { Renderer } from './renderer';
import { GpuBuffer, GuestPool, Surface, Texture, type Counted } from './resources';
import type { VertexLayout } from './vertex-format';

/** Stack arguments of the IDirect3DDevice9 methods */
const DEVICE_ARGS = [
  3, 1, 1, 1, 1, 1, 2, 2, 3, 2, 4, 4, 2, 3, 3, 1, 2, 5, 5, 3, 2, 4, 3, 9, 10, 8, 7, 7, 9, 9, 5, 3, 3, 3, 6, 4, 7, 3, 3, 2, 2, 1, 1, 7,
  3, 3, 3, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1, 2, 2, 2, 3, 3, 4, 4, 4, 4, 2, 3, 3, 2, 2, 2, 2, 2, 1, 2, 1, 4, 7, 5, 9, 7,
  3, 2, 2, 2, 2, 3, 2, 2, 4, 4, 4, 4, 4, 4, 5, 5, 3, 3, 2, 2, 3, 2, 2, 4, 4, 4, 4, 4, 4, 4, 4, 2, 3,
];
const MAX_EXTENT = 8192;
const D3DSWAPEFFECT_COPY = 3;

export interface Creation { direct3d: number; window: number; behavior: number }

/** D3DPRESENT_PARAMETERS, whose fields all have 4 bytes */
export const Parameter = { width: 0, height: 1, format: 2, backBuffers: 3, samples: 4, swapEffect: 6, window: 7, windowed: 8, autoDepth: 9, depthFormat: 10, flags: 11, refresh: 12, interval: 13 } as const;
const PARAMETERS = 14;

export class Device implements Counted {
  address = 0;
  references = 1;
  holds = 0;
  parameters: number[] = new Array(PARAMETERS).fill(0);
  state!: DeviceState;
  backBuffer!: Surface;
  depthBuffer: Surface | null = null;
  recording: StateBlock | null = null;
  readonly renderer: Renderer;
  readonly pool: GuestPool;
  readonly display: Display;
  readonly classes: ObjectClasses;
  nextShader = 1;

  constructor(readonly emu: Emulator, readonly creation: Creation) {
    this.renderer = new Renderer(emu, 1, 1);
    this.pool = new GuestPool(emu);
    this.display = directDrawOf(emu).ctx.display;
    this.classes = objectClasses(this);
  }

  get window(): number { return this.parameters[Parameter.window] || this.creation.window; }

  /** Set the screen mode and make the buffers that the parameters ask for; also completes the parameters */
  configure(address: number): boolean {
    const { emu, display } = this, { memory } = emu;
    const p = Array.from({ length: PARAMETERS }, (_, i) => memory.readU32(address + i * 4));
    const window = p[Parameter.window] || this.creation.window;
    if (p[Parameter.windowed]) {
      const wnd = emu.handles.get<WindowInfo>(window);
      const { cw, ch } = wnd ? getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height) : { cw: emu.screenWidth, ch: emu.screenHeight };
      p[Parameter.width] ||= Math.max(1, cw);
      p[Parameter.height] ||= Math.max(1, ch);
      if (!p[Parameter.format]) p[Parameter.format] = D3DFMT.X8R8G8B8;
    }
    p[Parameter.backBuffers] = Math.max(1, p[Parameter.backBuffers]);
    const [width, height, format] = p;
    if (!width || !height || width > MAX_EXTENT || height > MAX_EXTENT) return false;

    if (p[Parameter.windowed]) {
      display.restoreMode();
      display.setCooperativeLevel(window, DDSCL_NORMAL);
    } else {
      display.setCooperativeLevel(window, DDSCL_EXCLUSIVE);
      display.setMode(width, height, format === D3DFMT.R5G6B5 ? 16 : 32);
    }
    p.forEach((value, i) => memory.writeU32(address + i * 4, value));
    this.parameters = p;

    this.letGoOfAll();
    this.backBuffer = this.createSurface(width, height, format, D3DUSAGE_RENDERTARGET, D3DPOOL.default, 0);
    this.backBuffer.texture.holds++;
    if (p[Parameter.autoDepth]) {
      this.depthBuffer = this.createSurface(width, height, p[Parameter.depthFormat], D3DUSAGE_DEPTHSTENCIL, D3DPOOL.default, 0);
      this.depthBuffer.texture.holds++;
    }
    const before = this.state;
    this.state = new DeviceState(this.depthBuffer !== null);
    if (before) this.state.countFrom(before);
    this.setTarget(0, this.backBuffer);
    this.setDepth(this.depthBuffer);
    return true;
  }

  get keepsBackBuffer(): boolean { return this.parameters[Parameter.swapEffect] === D3DSWAPEFFECT_COPY; }

  /** Give up everything that is set, and the buffers of the swap chain */
  letGoOfAll(): void {
    const { state, renderer } = this;
    if (!state) return;
    state.textures.forEach((_, i) => this.write(Kind.texture, i, null));
    state.streams.forEach((_, i) => this.write(Kind.stream, i, { buffer: null, offset: 0, stride: 0 }));
    for (const kind of [Kind.indices, Kind.layout, Kind.vertexShader, Kind.pixelShader]) this.write(kind, 0, null);
    renderer.targets.forEach((_, i) => this.setTarget(i, null));
    this.setDepth(null);
    for (const own of [this.backBuffer, this.depthBuffer]) if (own) { own.texture.holds--; this.settle(own.texture); }
    this.depthBuffer = null;
  }

  createSurface(width: number, height: number, format: number, usage: number, pool: number, references: number): Surface {
    const texture = new Texture({ kind: '2d', format, usage, pool, width, height, depth: 1, levels: 1 }, true);
    texture.references = references;
    return this.surfaceOf(texture, 0, 0);
  }

  /** The surface object for a level of a texture */
  surfaceOf(texture: Texture, face: number, index: number): Surface {
    const key = face * texture.levelCount + index;
    let surface = texture.surfaces.get(key);
    if (!surface) {
      texture.surfaces.set(key, surface = new Surface(texture, face, index));
      surface.address = this.classes.surface.create(surface);
    }
    return surface;
  }

  hold(object: Counted | null): void { if (object) object.holds++; }
  letGo(object: Counted | null): void {
    if (!object) return;
    object.holds--;
    this.settle(object);
  }

  addReference(object: Counted): number { return ++object.references; }
  release(object: Counted): number {
    if (object.references > 0) object.references--;
    this.settle(object);
    return object.references;
  }

  /** Delete an object that nobody uses any more */
  private settle(object: Counted): void {
    if (object.references > 0 || object.holds > 0) return;
    const { classes, renderer } = this;
    if (object instanceof Texture) {
      for (const surface of object.surfaces.values()) { renderer.framebuffers.forget(surface); classes.surface.delete(surface.address); }
      object.surfaces.clear();
      object.dispose(renderer.gl);
    } else if (object instanceof GpuBuffer) object.dispose(renderer.gl);
    if (object.address) for (const each of Object.values(classes) as ComClass<unknown>[]) if (each.get(object.address) === object) each.delete(object.address);
  }

  setTarget(index: number, surface: Surface | null): void {
    const { targets } = this.renderer, old = targets[index];
    this.hold(surface?.texture ?? null);
    targets[index] = surface;
    this.letGo(old?.texture ?? null);
    if (index || !surface) return;
    const { width, height } = surface.level;
    this.state.write(Kind.viewport, 0, { x: 0, y: 0, width, height, near: 0, far: 1 });
    this.state.write(Kind.scissor, 0, { x: 0, y: 0, width, height });
  }

  setDepth(surface: Surface | null): void {
    const old = this.renderer.depth;
    this.hold(surface?.texture ?? null);
    this.renderer.depth = surface;
    this.letGo(old?.texture ?? null);
  }

  /** Change a part of the state, or note the change in the state block being recorded */
  set(kind: number, index: number, value: unknown): void {
    if (this.recording) this.recording.record(kind, index, value);
    else this.write(kind, index, value);
  }

  write(kind: number, index: number, value: unknown): void {
    const held = (v: unknown): Counted | null => {
      switch (kind) {
        case Kind.texture: case Kind.indices: case Kind.layout: case Kind.vertexShader: case Kind.pixelShader: return v as Counted | null;
        case Kind.stream: return (v as Stream).buffer;
      }
      return null;
    };
    const next = held(value), old = held(this.state.read(kind, index));
    this.hold(next);
    this.state.write(kind, index, value);
    this.letGo(old);
  }

  /** Read back what was drawn, before the program reads a surface */
  fetch(surface: Surface): void {
    if (!surface.texture.rendered) return;
    this.renderer.framebuffers.read(surface);
    if (surface.texture.levels.length === 1) surface.texture.rendered = false;
  }

  finish(): void {
    this.letGoOfAll();
    this.display.restoreMode();
    this.renderer.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

export type { Query, Shader, VertexLayout };

/** Create a device; returns its address, or 0 if there is no graphics chip to draw with */
export function createDevice(emu: Emulator, creation: Creation, parameters: number): number {
  let device: Device;
  try {
    device = new Device(emu, creation);
  } catch (error) {
    console.warn('[D3D9] no device:', error);
    return 0;
  }
  if (!device.configure(parameters)) return 0;
  const methods: ComMethods = { ...stateMethods(device), ...resourceMethods(device), ...drawMethods(device), ...swapMethods(device) };
  return device.address = new ComClass<Device>(emu, 'IDirect3DDevice9', DEVICE_ARGS, () => methods).create(device);
}
