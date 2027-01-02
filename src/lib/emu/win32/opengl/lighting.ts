/** Colours and texture coordinates of single vertices, for the raster position and glRenderMode(GL_FEEDBACK): all others are worked out by WebGL */
import * as GL from './constants';
import { mat3NormalFromMat4, transform } from './matrix';
import type { GLState, Material } from './state';

const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: number[]): number[] => { const length = Math.hypot(...v) || 1; return v.map(x => x / length); };
const clamp = (v: number): number => Math.min(1, Math.max(0, v));

export function eyeNormal(state: GLState, normal: ArrayLike<number>): number[] {
  const m = mat3NormalFromMat4(state.modelview.top);
  const n = [0, 1, 2].map(i => m[i] * normal[0] + m[i + 3] * normal[1] + m[i + 6] * normal[2]);
  return state.caps.has(GL.NORMALIZE) || state.caps.has(GL.RESCALE_NORMAL) ? unit(n) : n;
}

/** A material, with the colour of the vertex in the parts that follow it */
function materialWith(state: GLState, color: number[], back: boolean): Material {
  const { lighting: { front, back: behind, colorFace, colorMode } } = state.attributes, material = { ...(back ? behind : front) };
  if (!state.caps.has(GL.COLOR_MATERIAL) || colorFace === (back ? GL.FRONT : GL.BACK)) return material;
  if (colorMode === GL.AMBIENT || colorMode === GL.AMBIENT_AND_DIFFUSE) material.ambient = color;
  if (colorMode === GL.DIFFUSE || colorMode === GL.AMBIENT_AND_DIFFUSE) material.diffuse = color;
  if (colorMode === GL.SPECULAR) material.specular = color;
  if (colorMode === GL.EMISSION) material.emission = color;
  return material;
}

/** `eye`: the place of the vertex in eye coordinates, `n` its normal there */
export function litColor(state: GLState, eye: number[], n: number[], color: number[], back = false): number[] {
  if (!state.caps.has(GL.LIGHTING)) return color.map(clamp);
  const { lights, ambient: everywhere, localViewer } = state.attributes.lighting, { ambient, diffuse, specular, emission, shininess } = materialWith(state, color, back);
  const normal = back ? n.map(x => -x) : n, place = eye.slice(0, 3).map(x => x / (eye[3] || 1)), viewer = localViewer ? unit(place.map(x => -x)) : [0, 0, 1];
  const sum = [0, 1, 2].map(c => emission[c] + ambient[c] * everywhere[c]);
  lights.forEach((light, i) => {
    if (!state.caps.has(GL.LIGHT0 + i)) return;
    const { position: p, attenuation: [constant, linear, quadratic] } = light, near = p[3] !== 0;
    const to = near ? place.map((x, c) => p[c] / p[3] - x) : p.slice(0, 3), distance = Math.hypot(...to), l = unit(to);
    let strength = near ? 1 / (constant + linear * distance + quadratic * distance * distance) : 1;
    if (light.spotCutoff !== 180) {
      const along = -dot(l, unit(light.spotDirection));
      strength *= along < Math.cos(light.spotCutoff * Math.PI / 180) ? 0 : Math.max(0, along) ** light.spotExponent;
    }
    const facing = Math.max(0, dot(normal, l)), shine = facing > 0 ? Math.max(0, dot(normal, unit(l.map((x, c) => x + viewer[c])))) ** shininess : 0;
    for (let c = 0; c < 3; c++) sum[c] += strength * (ambient[c] * light.ambient[c] + facing * diffuse[c] * light.diffuse[c] + shine * specular[c] * light.specular[c]);
  });
  return [...sum, diffuse[3]].map(clamp);
}

/** Coordinates for a texture unit after GL_TEXTURE_GEN and the texture matrix */
export function textureCoordinates(state: GLState, unitIndex: number, object: number[], eye: number[], n: number[], given: number[]): number[] {
  const { gen, genEnabled } = state.attributes.texture.units[unitIndex], plane = (p: number[], v: number[]): number => p.reduce((sum, factor, i) => sum + factor * v[i], 0);
  const view = unit(eye.slice(0, 3)), twice = 2 * dot(n, view), r = view.map((x, i) => x - twice * n[i]), m = 2 * Math.hypot(r[0], r[1], r[2] + 1) || 1;
  const made = given.map((value, i) => {
    if (!genEnabled[i]) return value;
    const { mode, object: inObject, eye: inEye } = gen[i];
    return mode === GL.OBJECT_LINEAR ? plane(inObject, object) : mode === GL.EYE_LINEAR ? plane(inEye, eye) : i < 2 ? r[i] / m + 0.5 : i === 3 ? 1 : 0;
  });
  return transform(state.textureMatrices[unitIndex].top, made);
}
