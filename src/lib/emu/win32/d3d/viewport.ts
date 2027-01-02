import type { ComMethods } from '../com-object';
import { DDERR_INVALIDPARAMS, DDERR_UNSUPPORTED, E_NOINTERFACE } from '../ddraw/constants';
import type { Context } from '../ddraw/context';
import { readRect } from '../ddraw/pixels';
import { CLEAR, D3DERR_NOVIEWPORTS, D3DTRANSFORM_CLIPPED, D3D_OK, LIGHT, SIZEOF_HVERTEX, TRANSFORM_DATA } from './constants';
import type { ViewportObject } from './device';
import { clearDevice } from './drawing';
import { packColor, readLight, type Light, type Material } from './lighting';
import type { D3DObjects } from './objects';
import { transformOf } from './process-vertices';
import { clipFlags, project, toBits, toFloat, transform, type Viewport } from './vertices';

/** Stack arguments of the IDirect3DViewport3 and IDirect3DMaterial3 methods */
export const VIEWPORT_ARGS = [3, 1, 1, 2, 2, 2, 5, 3, 2, 3, 2, 3, 4, 2, 2, 4, 2, 2, 2, 3, 7];
export const MATERIAL_ARGS = [3, 1, 1, 2, 2, 3];
/** And of IDirect3DLight */
export const LIGHT_ARGS = [3, 1, 1, 2, 2, 2];

const SIZEOF_VIEWPORT = 44, SIZEOF_MATERIAL = 80;
const MATERIAL = { diffuse: 4, ambient: 20, specular: 36, emissive: 52, power: 68 }, SIZEOF_RECT = 16;
const NEXT = 1, FIRST = 2, LAST = 4; // D3DNEXT_*
const SIZEOF_VERTEX = 32, SIZEOF_POSITION = 16; // of D3DLVERTEX and D3DTLVERTEX

export function materialMethods(ctx: Context) {
  const { emu } = ctx, { memory } = emu;
  return (get: () => Material): ComMethods => ({
    0: () => E_NOINTERFACE,
    1: () => ++get().references,
    2: () => (get().references = Math.max(0, get().references - 1)),
    3: () => { // SetMaterial(this, material)
      const float = (offset: number): number => toFloat(memory.readU32(emu.readArg(1) + offset));
      for (const part of ['diffuse', 'ambient', 'specular', 'emissive'] as const) get()[part] = [0, 4, 8, 12].map(offset => float(MATERIAL[part] + offset));
      get().power = float(MATERIAL.power);
      return D3D_OK;
    },
    4: () => { // GetMaterial(this, material)
      const at = emu.readArg(1), material = get();
      memory.fill(at, SIZEOF_MATERIAL, 0);
      memory.writeU32(at, SIZEOF_MATERIAL);
      for (const part of ['diffuse', 'ambient', 'specular', 'emissive'] as const) material[part].forEach((value, i) => memory.writeU32(at + MATERIAL[part] + i * 4, toBits(value)));
      memory.writeU32(at + MATERIAL.power, toBits(material.power));
      return D3D_OK;
    },
    5: () => { memory.writeU32(emu.readArg(2), emu.readArg(0)); return D3D_OK; }, // GetHandle(this, device, out)
  });
}

export function lightMethods(ctx: Context) {
  const { emu } = ctx, { memory } = emu;
  return (get: () => Light): ComMethods => ({
    0: () => E_NOINTERFACE,
    1: () => ++get().references,
    2: () => (get().references = Math.max(0, get().references - 1)),
    3: () => D3D_OK, // Initialize
    4: () => { readLight(memory, emu.readArg(1), get()); return D3D_OK; }, // SetLight(this, light)
    5: () => { // GetLight(this, light)
      const at = emu.readArg(1), size = memory.readU32(at), { type, color, position, direction, range, falloff, attenuation, theta, phi, flags } = get();
      memory.writeU32(at + LIGHT.type, type);
      [...color, ...position, ...direction, range, falloff, ...attenuation, theta, phi].forEach((value, i) => memory.writeU32(at + LIGHT.color + i * 4, toBits(value)));
      if (size >= LIGHT.size) memory.writeU32(at + LIGHT.flags, flags);
      return D3D_OK;
    },
  });
}

export function viewportMethods(ctx: Context, objects: D3DObjects) {
  const { emu } = ctx, { memory } = emu;
  return (get: () => ViewportObject): ComMethods => {
    const float = (index: number): number => toFloat(memory.readU32(emu.readArg(1) + index * 4));
    const readArea = () => {
      const [x, y, width, height] = [1, 2, 3, 4].map(i => memory.readU32(emu.readArg(1) + i * 4));
      return { x, y, width, height, minZ: float(9), maxZ: float(10) };
    };
    const writeArea = (area: Viewport, middle: number[]): number => {
      const at = emu.readArg(1);
      [SIZEOF_VIEWPORT, area.x, area.y, area.width, area.height].forEach((value, i) => memory.writeU32(at + i * 4, value));
      [...middle, area.minZ, area.maxZ].forEach((value, i) => memory.writeU32(at + 20 + i * 4, toBits(value)));
      return D3D_OK;
    };
    const setArea = (area: Viewport): number => {
      if (!area.width || !area.height || !area.clipWidth || !area.clipHeight) return DDERR_INVALIDPARAMS;
      if (!(area.maxZ > area.minZ)) Object.assign(area, { minZ: 0, maxZ: 1 });
      get().area = area;
      return D3D_OK;
    };
    /** Clear areas of the viewport: all of it when none is given */
    const clear = (flags: number, color: number, depth: number, stencil: number): number => {
      const { device, area } = get(), count = emu.readArg(1), rects = emu.readArg(2);
      if (!device || !area) return D3DERR_NOVIEWPORTS;
      const areas = count && rects ? Array.from({ length: count }, (_, i) => readRect(memory, rects + i * SIZEOF_RECT))
        : [{ left: area.x, top: area.y, right: area.x + area.width, bottom: area.y + area.height }];
      clearDevice(ctx, objects, device, areas, flags, color, depth, stencil);
      return D3D_OK;
    };

    const transformVertices = (): number => {
      const { device, area } = get();
      if (!device || !area) return D3DERR_NOVIEWPORTS;
      const [, count, data, flags, offscreen] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
      const field = (offset: number): number => memory.readU32(data + offset);
      const matrix = transformOf(device), clipped = (flags & D3DTRANSFORM_CLIPPED) !== 0;
      const extent = [Infinity, Infinity, -Infinity, -Infinity];
      let everywhere = count ? ~0 >>> 26 : 0, anywhere = 0;
      const input = field(TRANSFORM_DATA.input), output = field(TRANSFORM_DATA.output), homogeneous = field(TRANSFORM_DATA.homogeneous);
      for (let i = 0; i < count; i++) {
        const from = input + i * field(TRANSFORM_DATA.inputSize), to = output + i * field(TRANSFORM_DATA.outputSize);
        const [x, y, z] = [0, 4, 8].map(offset => toFloat(memory.readU32(from + offset)));
        // Colors and texture coordinates come along
        if (output !== input) memory.copyFrom(to + SIZEOF_POSITION, memory.slice(from + SIZEOF_POSITION, SIZEOF_VERTEX - SIZEOF_POSITION).slice());
        const point = transform(matrix, x, y, z), outside = clipped ? clipFlags(point, area) : 0;
        everywhere &= outside;
        anywhere |= outside;
        if (clipped && homogeneous) {
          const at = homogeneous + i * SIZEOF_HVERTEX;
          memory.writeU32(at, outside);
          [point.x, point.y, point.z].forEach((value, k) => memory.writeU32(at + 4 + k * 4, toBits(value)));
        }
        if (outside) continue; // has no place on the screen
        const screen = project(point, area);
        [screen.x, screen.y, screen.z, screen.rhw].forEach((value, k) => memory.writeU32(to + k * 4, toBits(value)));
        extent[0] = Math.min(extent[0], screen.x); extent[1] = Math.min(extent[1], screen.y);
        extent[2] = Math.max(extent[2], screen.x); extent[3] = Math.max(extent[3], screen.y);
      }
      memory.writeU32(data + TRANSFORM_DATA.clipIntersection, everywhere);
      memory.writeU32(data + TRANSFORM_DATA.clipUnion, anywhere);
      if (extent[0] <= extent[2]) extent.forEach((value, k) => memory.writeU32(data + TRANSFORM_DATA.extent + k * 4, Math.round(value) >>> 0));
      if (offscreen) memory.writeU32(offscreen, everywhere);
      return D3D_OK;
    };

    const background = (): number => {
      const material = objects.materials.get(get().background);
      return material ? packColor(material.diffuse) : 0;
    };

    const methods: ComMethods = {};
    // Backgrounds from a depth surface, and LightElements, which Direct3D does not have either
    for (let i = 0; i < VIEWPORT_ARGS.length; i++) methods[i] = () => DDERR_UNSUPPORTED;
    return {
      ...methods,
      0: () => E_NOINTERFACE,
      1: () => ++get().references,
      2: () => (get().references = Math.max(0, get().references - 1)),
      3: () => D3D_OK, // Initialize
      4: () => { // GetViewport(this, viewport)
        const { area } = get();
        if (!area) return DDERR_INVALIDPARAMS;
        return writeArea(area, [area.width / area.clipWidth, area.height / area.clipHeight, area.clipWidth / 2, area.clipHeight / 2]);
      },
      5: () => { // SetViewport(this, viewport)
        const area = readArea(), clipWidth = area.width / (float(5) || 1), clipHeight = area.height / (float(6) || 1);
        return setArea({ ...area, clipX: -clipWidth / 2, clipY: clipHeight / 2, clipWidth, clipHeight });
      },
      6: transformVertices, // TransformVertices(this, count, data, flags, offscreen)
      8: () => { get().background = emu.readArg(1); return D3D_OK; }, // SetBackground(this, material)
      9: () => { // GetBackground(this, material, valid)
        memory.writeU32(emu.readArg(1), get().background);
        memory.writeU32(emu.readArg(2), get().background ? 1 : 0);
        return D3D_OK;
      },
      12: () => clear(emu.readArg(3) & (CLEAR.target | CLEAR.depth), background(), 1, 0), // Clear(this, count, rects, flags)
      13: () => { // AddLight(this, light)
        const light = objects.lights.get(emu.readArg(1)), { lights } = get();
        if (!light || lights.includes(emu.readArg(1))) return DDERR_INVALIDPARAMS;
        light.references++;
        lights.push(emu.readArg(1));
        return D3D_OK;
      },
      14: () => { // DeleteLight(this, light)
        const { lights } = get(), index = lights.indexOf(emu.readArg(1));
        if (index < 0) return DDERR_INVALIDPARAMS;
        objects.lights.get(emu.readArg(1))!.references--;
        lights.splice(index, 1);
        return D3D_OK;
      },
      15: () => { // NextLight(this, light, out, flags)
        const { lights } = get(), flags = emu.readArg(3);
        const found = flags === FIRST ? lights[0] : flags === LAST ? lights[lights.length - 1] : flags === NEXT ? lights[lights.indexOf(emu.readArg(1)) + 1] : undefined;
        memory.writeU32(emu.readArg(2), found ?? 0);
        if (!found) return DDERR_INVALIDPARAMS;
        objects.lights.get(found)!.references++;
        return D3D_OK;
      },
      16: () => { // GetViewport2(this, viewport)
        const { area } = get();
        return area ? writeArea(area, [area.clipX, area.clipY, area.clipWidth, area.clipHeight]) : DDERR_INVALIDPARAMS;
      },
      17: () => setArea({ ...readArea(), clipX: float(5), clipY: float(6), clipWidth: float(7), clipHeight: float(8) }), // SetViewport2(this, viewport)
      20: () => clear(emu.readArg(3), emu.readArg(4), toFloat(emu.readArg(5)), emu.readArg(6)), // Clear2(this, count, rects, flags, color, depth, stencil)
    };
  };
}
