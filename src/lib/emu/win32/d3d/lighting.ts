import type { Emulator } from '../../emulator';
import { FOG_MODE, LIGHT, LIGHT_ACTIVE, LIGHT_NO_SPECULAR, LIGHT_STATE, LIGHT_TYPE, TRANSFORM } from './constants';
import type { Device } from './device';
import { IDENTITY, multiply, toFloat, type Matrix } from './vertices';

/** Red, green, blue and alpha from 0 to 1 */
export type Color = number[];
export interface Material { diffuse: Color; ambient: Color; specular: Color; emissive: Color; power: number; references: number }
export interface Light {
  type: number; color: Color; position: number[]; direction: number[]; range: number; falloff: number; attenuation: number[];
  theta: number; phi: number; flags: number; references: number;
}

export const newMaterial = (): Material => ({ diffuse: [1, 1, 1, 1], ambient: [0, 0, 0, 0], specular: [0, 0, 0, 0], emissive: [0, 0, 0, 0], power: 0, references: 1 });
export const newLight = (): Light => ({
  type: 0, color: [0, 0, 0, 0], position: [0, 0, 0], direction: [0, 0, 0], range: 0, falloff: 0, attenuation: [1, 0, 0], theta: 0, phi: 0, flags: 0, references: 1,
});

/** Read a D3DLIGHT or D3DLIGHT2 */
export function readLight(memory: Emulator['memory'], address: number, light: Light): void {
  const float = (offset: number): number => toFloat(memory.readU32(address + offset));
  const floats = (offset: number, count: number): number[] => Array.from({ length: count }, (_, i) => float(offset + i * 4));
  Object.assign(light, {
    type: memory.readU32(address + LIGHT.type), color: floats(LIGHT.color, 4), position: floats(LIGHT.position, 3), direction: floats(LIGHT.direction, 3),
    range: float(LIGHT.range), falloff: float(LIGHT.falloff), attenuation: floats(LIGHT.attenuation, 3), theta: float(LIGHT.theta), phi: float(LIGHT.phi),
    flags: memory.readU32(address) >= LIGHT.size ? memory.readU32(address + LIGHT.flags) : LIGHT_ACTIVE,
  });
}

const channel = (value: number): number => Math.round(Math.max(0, Math.min(1, value)) * 255);
export const packColor = ([r, g, b, a]: Color): number => ((channel(a) << 24) | (channel(r) << 16) | (channel(g) << 8) | channel(b)) >>> 0;
export const unpackColor = (color: number): Color => [16, 8, 0, 24].map(shift => ((color >>> shift) & 0xFF) / 255);

type Vector = [number, number, number];
const dot = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalize = (v: Vector): Vector => {
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
};
const turned = (m: Matrix, [x, y, z]: Vector): Vector =>
  [x * m[0] + y * m[4] + z * m[8], x * m[1] + y * m[5] + z * m[9], x * m[2] + y * m[6] + z * m[10]];

/** Colors of vertices by their normals, the material and the lights of the viewport */
export class Lighting {
  private readonly world: Matrix;
  private readonly eye: Vector;
  private readonly ambient: Color;
  private readonly active: Light[];
  private readonly usesVertexColor: boolean;

  constructor(device: Device, private readonly material: Material, lights: Light[]) {
    this.world = device.matrices.get(TRANSFORM.world) ?? IDENTITY;
    const view = device.matrices.get(TRANSFORM.view) ?? IDENTITY;
    // Views only turn and move, so that the transposed rotation leads back
    this.eye = [0, 1, 2].map(i => -(view[12] * view[i * 4] + view[13] * view[i * 4 + 1] + view[14] * view[i * 4 + 2])) as Vector;
    this.ambient = unpackColor(device.lightStates.get(LIGHT_STATE.ambient) ?? 0);
    this.active = lights.filter(light => light.flags & LIGHT_ACTIVE);
    this.usesVertexColor = (device.lightStates.get(LIGHT_STATE.colorVertex) ?? 1) !== 0;
  }

  /** The diffuse and the specular color */
  colorsOf(place: Vector, direction: Vector, vertexColor: number | undefined): [number, number] {
    const { world, material } = this;
    const own = this.usesVertexColor && vertexColor !== undefined ? unpackColor(vertexColor) : material.diffuse;
    const turnedPlace = turned(world, place);
    const at: Vector = [turnedPlace[0] + world[12], turnedPlace[1] + world[13], turnedPlace[2] + world[14]];
    const normal = normalize(turned(world, direction));
    const diffuse = [0, 1, 2].map(i => material.emissive[i] + this.ambient[i] * material.ambient[i]), specular = [0, 0, 0];
    for (const light of this.active) {
      const { toward, strength } = reach(light, at);
      const facing = dot(normal, toward);
      if (strength <= 0 || facing <= 0) continue;
      for (let i = 0; i < 3; i++) diffuse[i] += strength * facing * light.color[i] * own[i];
      if (!material.power || light.flags & LIGHT_NO_SPECULAR) continue;
      const viewer = normalize([this.eye[0] - at[0], this.eye[1] - at[1], this.eye[2] - at[2]]);
      const shine = Math.max(0, dot(normal, normalize([toward[0] + viewer[0], toward[1] + viewer[1], toward[2] + viewer[2]]))) ** material.power;
      for (let i = 0; i < 3; i++) specular[i] += strength * shine * light.color[i] * material.specular[i];
    }
    return [packColor([...diffuse, own[3]]), packColor([...specular, 1])];
  }
}

/** The direction toward a light and how strong it arrives */
function reach(light: Light, at: Vector): { toward: Vector; strength: number } {
  const direction = light.direction as Vector, position = light.position as Vector;
  if (light.type === LIGHT_TYPE.directional) return { toward: normalize([-direction[0], -direction[1], -direction[2]]), strength: 1 };
  if (light.type === LIGHT_TYPE.parallelPoint) return { toward: normalize(position), strength: 1 };
  const way: Vector = [position[0] - at[0], position[1] - at[1], position[2] - at[2]], distance = Math.hypot(...way);
  if (distance > light.range) return { toward: way, strength: 0 };
  const toward = normalize(way), near = light.range ? (light.range - distance) / light.range : 0;
  let strength = light.attenuation[0] + near * light.attenuation[1] + near * near * light.attenuation[2];
  if (light.type === LIGHT_TYPE.spot) {
    const angle = -dot(toward, normalize(direction)), inner = Math.cos(light.theta / 2), outer = Math.cos(light.phi / 2);
    if (angle <= outer) strength = 0;
    else if (angle < inner) strength *= ((angle - outer) / (inner - outer)) ** (light.falloff || 1);
  }
  return { toward, strength };
}

/** How much of a color remains at a distance, by the fog that the light states ask for; null when there is none */
export function vertexFog(device: Device): ((x: number, y: number, z: number) => number) | null {
  const float = (state: number): number => toFloat(device.lightStates.get(state) ?? 0);
  const mode = device.lightStates.get(LIGHT_STATE.fogMode) ?? FOG_MODE.none;
  if (mode === FOG_MODE.none) return null;
  const start = float(LIGHT_STATE.fogStart), end = float(LIGHT_STATE.fogEnd), density = float(LIGHT_STATE.fogDensity);
  const toView = multiply(device.matrices.get(TRANSFORM.world) ?? IDENTITY, device.matrices.get(TRANSFORM.view) ?? IDENTITY);
  return (x, y, z) => {
    const distance = Math.abs(x * toView[2] + y * toView[6] + z * toView[10] + toView[14]);
    const clear = mode === FOG_MODE.linear ? (end - distance) / (end - start) : Math.exp(-((distance * density) ** (mode === FOG_MODE.exp2 ? 2 : 1)));
    return channel(clear);
  };
}
