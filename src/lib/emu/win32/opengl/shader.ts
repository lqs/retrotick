/** The fixed functions of OpenGL 1 as shaders, written for what is enabled */
import * as GL from './constants';

export interface CombineFeatures { rgb: number; alpha: number; sourceRgb: number[]; sourceAlpha: number[]; operandRgb: number[]; operandAlpha: number[] }
export interface UnitFeatures { oneDimensional: boolean; base: number; mode: number; /** Modes of GL_TEXTURE_GEN for S, T, R and Q; 0 when it is off */ gen: number[]; combine: CombineFeatures | null }
export interface Features {
  lit: boolean; lights: number[]; localViewer: boolean; twoSide: boolean;
  /** 1 for the front, 2 for the back */
  colorFaces: number; colorMode: number;
  normalize: boolean; flat: boolean; clipPlanes: number[]; fog: number; alphaFunc: number;
  lineStipple: boolean; polygonStipple: boolean; roundPoints: boolean; logicColor: 'inverted' | 'white' | null;
  units: (UnitFeatures | null)[];
}

const HEADER = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
const isGenerated = (features: Features, mode: number): boolean => features.units.some(unit => unit?.gen.includes(mode));

function lighting(f: Features): string {
  const perLight = f.lights.map(i => `{
    vec4 p = uLightPosition[${i}];
    vec3 l = p.w == 0.0 ? p.xyz : p.xyz / p.w - e;
    float d = length(l);
    l = d > 0.0 ? l / d : l;
    vec4 k = uLightFactors[${i}], s = uLightSpot[${i}];
    float a = p.w == 0.0 ? 1.0 : 1.0 / (k.x + k.y * d + k.z * d * d);
    if (s.w > -0.99999) {
      float c = dot(-l, s.xyz);
      a *= c < s.w ? 0.0 : k.w == 0.0 ? 1.0 : pow(max(c, 1e-6), k.w);
    }
    float nl = max(dot(n, l), 0.0);
    vec3 sum = ambient.rgb * uLightAmbient[${i}].rgb + nl * diffuse.rgb * uLightDiffuse[${i}].rgb;
    if (nl > 0.0) {
      float nh = max(dot(n, normalize(l + v)), 0.0);
      sum += (shininess == 0.0 ? 1.0 : pow(max(nh, 1e-6), shininess)) * specular.rgb * uLightSpecular[${i}].rgb;
    }
    c += a * sum;
  }`).join('\n');
  return `
uniform vec4 uLightPosition[8], uLightSpot[8], uLightFactors[8], uLightAmbient[8], uLightDiffuse[8], uLightSpecular[8];
uniform vec4 uMaterial[8], uModelAmbient;
uniform vec2 uShininess;
vec4 lit(vec3 n, vec3 e, vec4 ambient, vec4 diffuse, vec4 specular, vec4 emission, float shininess) {
  vec3 v = ${f.localViewer ? 'normalize(-e)' : 'vec3(0.0, 0.0, 1.0)'};
  vec3 c = emission.rgb + ambient.rgb * uModelAmbient.rgb;
  ${perLight}
  return clamp(vec4(c, diffuse.a), 0.0, 1.0);
}`;
}
/** The call of lit() for one side, where the colour of the vertex may stand for parts of the material */
function litSide(f: Features, back: boolean): string {
  const follows = (f.colorFaces & (back ? 2 : 1)) !== 0, at = back ? 4 : 0;
  const part = (i: number, ...modes: number[]): string => (follows && modes.includes(f.colorMode) ? 'aColor' : `uMaterial[${at + i}]`);
  return `lit(${back ? '-n' : 'n'}, eye.xyz, ${part(0, GL.AMBIENT, GL.AMBIENT_AND_DIFFUSE)}, ${part(1, GL.DIFFUSE, GL.AMBIENT_AND_DIFFUSE)}, `
    + `${part(2, GL.SPECULAR)}, ${part(3, GL.EMISSION)}, uShininess.${back ? 'y' : 'x'})`;
}

export function vertexShader(f: Features): string {
  const shade = f.flat ? 'flat ' : '', sphere = isGenerated(f, GL.SPHERE_MAP), needsNormal = f.lit || sphere;
  const coordinates = f.units.map((unit, u) => {
    if (!unit) return '';
    const parts = unit.gen.map((mode, c) => (mode === GL.OBJECT_LINEAR ? `dot(uGen${u}[${c}], aPosition)`
      : mode === GL.EYE_LINEAR ? `dot(uGen${u}[${c}], eye)` : mode === GL.SPHERE_MAP ? `sphere.${'xyzw'[c]}` : `aTexCoord${u}.${'xyzw'[c]}`));
    return `vTexCoord${u} = uTextureMatrix${u} * vec4(${parts.join(', ')});`;
  });
  return `${HEADER}
layout(location = 0) in vec4 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec4 aTexCoord0;
layout(location = 4) in vec4 aTexCoord1;
layout(location = 5) in vec3 aOffset;
uniform mat4 uModelview, uTransform;
uniform mat3 uNormalMatrix;
uniform vec2 uPixel;
uniform float uPointSize;
${f.units.map((unit, u) => (unit ? `uniform mat4 uTextureMatrix${u}; uniform vec4 uGen${u}[4]; out vec4 vTexCoord${u};` : '')).join('\n')}
${f.clipPlanes.length ? `uniform vec4 uClipPlane[${f.clipPlanes.length}]; out float vClip[${f.clipPlanes.length}];` : ''}
${shade}out vec4 vColor;
${f.twoSide ? `${shade}out vec4 vBackColor;` : ''}
out float vFog, vStipple;
invariant gl_Position;
${f.lit ? lighting(f) : ''}
void main() {
  vec4 eye = uModelview * aPosition;
  gl_Position = uTransform * aPosition;
  vStipple = aOffset.z * gl_Position.w;
  gl_Position.xy += aOffset.xy * uPixel * gl_Position.w;
  gl_PointSize = uPointSize;
  vFog = abs(eye.z);
  ${needsNormal ? `vec3 n = uNormalMatrix * aNormal;${f.normalize ? ' n = dot(n, n) > 0.0 ? normalize(n) : n;' : ''}` : ''}
  ${sphere ? `vec3 u = normalize(eye.xyz), r = reflect(u, n);
  float m = 2.0 * length(vec3(r.xy, r.z + 1.0));
  vec4 sphere = vec4(m > 0.0 ? r.xy / m + 0.5 : vec2(0.5), 0.0, 1.0);` : ''}
  vColor = ${f.lit ? litSide(f, false) : 'clamp(aColor, 0.0, 1.0)'};
  ${f.twoSide ? `vBackColor = ${litSide(f, true)};` : ''}
  ${coordinates.join('\n  ')}
  ${f.clipPlanes.map((_, i) => `vClip[${i}] = dot(uClipPlane[${i}], eye);`).join('\n  ')}
}`;
}

/** One of the sources of GL_COMBINE, as a vec4 whose colour or alpha is used */
function combineArgument(unit: number, source: number, operand: number, alpha: boolean): string {
  const from = source === GL.TEXTURE ? 't' : source === GL.CONSTANT ? `uEnvColor${unit}` : source === GL.PRIMARY_COLOR ? 'primary' : 'c';
  const value = operand === GL.SRC_ALPHA || operand === GL.ONE_MINUS_SRC_ALPHA || alpha ? `${from}.a` : `${from}.rgb`;
  const inverted = operand === GL.ONE_MINUS_SRC_COLOR || operand === GL.ONE_MINUS_SRC_ALPHA;
  return alpha ? `(${inverted ? '1.0 - ' : ''}${value})` : `(${inverted ? '1.0 - ' : ''}vec3(${value}))`;
}
function combined(mode: number, [a, b, c]: string[]): string {
  switch (mode) {
    case GL.REPLACE: return a;
    case GL.ADD: return `${a} + ${b}`;
    case GL.ADD_SIGNED: return `${a} + ${b} - 0.5`;
    case GL.INTERPOLATE: return `mix(${b}, ${a}, ${c})`;
    case GL.SUBTRACT: return `${a} - ${b}`;
    default: return `${a} * ${b}`;
  }
}

/** What a texture unit does to the colour `c` with its texel `t` */
function environment(unit: UnitFeatures, u: number): string {
  const { base, mode, combine } = unit, hasColor = base !== GL.ALPHA, hasAlpha = base !== GL.RGB && base !== GL.LUMINANCE, constant = `uEnvColor${u}`;
  if (combine) {
    const rgb = combined(combine.rgb, combine.sourceRgb.map((source, i) => combineArgument(u, source, combine.operandRgb[i], false)));
    const alpha = combined(combine.alpha, combine.sourceAlpha.map((source, i) => combineArgument(u, source, combine.operandAlpha[i], true)));
    return `c = clamp(vec4((${rgb}) * uEnvScale${u}.x, (${alpha}) * uEnvScale${u}.y), 0.0, 1.0);`;
  }
  const intensity = base === GL.INTENSITY;
  switch (mode) {
    case GL.REPLACE: return `c = vec4(${hasColor ? 't.rgb' : 'c.rgb'}, ${hasAlpha ? 't.a' : 'c.a'});`;
    case GL.DECAL: return base === GL.RGBA ? 'c.rgb = mix(c.rgb, t.rgb, t.a);' : hasColor ? 'c.rgb = t.rgb;' : '';
    case GL.TEXTURE_ENV_BLEND: return `c = vec4(${hasColor ? `mix(c.rgb, ${constant}.rgb, t.rgb)` : 'c.rgb'}, ${intensity ? `mix(c.a, ${constant}.a, t.a)` : hasAlpha ? 'c.a * t.a' : 'c.a'});`;
    case GL.ADD: return `c = min(vec4(${hasColor ? 'c.rgb + t.rgb' : 'c.rgb'}, ${intensity ? 'c.a + t.a' : hasAlpha ? 'c.a * t.a' : 'c.a'}), 1.0);`;
    default: return `c *= vec4(${hasColor ? 't.rgb' : 'vec3(1.0)'}, ${hasAlpha ? 't.a' : '1.0'});`;
  }
}

/** The comparison of a fragment's alpha that lets it pass */
const COMPARISONS: Record<number, string> = {
  [GL.LESS]: '<', [0x0202]: '==', [GL.LEQUAL]: '<=', [GL.GREATER]: '>', [GL.NOTEQUAL]: '!=', [GL.GEQUAL]: '>=',
};
/** Alpha has the steps of a byte, so that comparing for equality works */
function alphaTest(func: number): string {
  if (func === GL.ALWAYS) return '';
  return func === GL.NEVER ? 'discard;' : `if (!(floor(c.a * 255.0 + 0.5) ${COMPARISONS[func]} uAlphaRef)) discard;`;
}
function fog(mode: number, distance: string): string {
  if (!mode) return '';
  const factor = mode === GL.FOG_LINEAR ? `(uFog.y - ${distance}) * uFog.z` : mode === GL.EXP2 ? `exp(-pow(uFog.x * ${distance}, 2.0))` : `exp(-uFog.x * ${distance})`;
  return `c.rgb = mix(uFogColor, c.rgb, clamp(${factor}, 0.0, 1.0));`;
}

export function fragmentShader(f: Features): string {
  const shade = f.flat ? 'flat ' : '';
  return `${HEADER}
${shade}in vec4 vColor;
${f.twoSide ? `${shade}in vec4 vBackColor;` : ''}
in float vFog, vStipple;
${f.clipPlanes.length ? `in float vClip[${f.clipPlanes.length}];` : ''}
${f.units.map((unit, u) => (unit ? `in vec4 vTexCoord${u}; uniform sampler2D uTexture${u}; uniform vec4 uEnvColor${u}; uniform vec2 uEnvScale${u};` : '')).join('\n')}
uniform float uAlphaRef;
uniform vec3 uFog, uFogColor;
uniform ivec2 uLineStipple;
${f.polygonStipple ? 'uniform uint uPolygonStipple[32];' : ''}
out vec4 color;
void main() {
  ${f.clipPlanes.map((_, i) => `if (vClip[${i}] < 0.0) discard;`).join('\n  ')}
  ${f.lineStipple ? 'if ((uLineStipple.y >> (int(floor(vStipple * gl_FragCoord.w)) / uLineStipple.x & 15) & 1) == 0) discard;' : ''}
  ${f.polygonStipple ? 'if ((uPolygonStipple[int(gl_FragCoord.y) & 31] >> uint(31 - (int(gl_FragCoord.x) & 31)) & 1u) == 0u) discard;' : ''}
  ${f.roundPoints ? 'if (distance(gl_PointCoord, vec2(0.5)) > 0.5) discard;' : ''}
  vec4 primary = ${f.twoSide ? 'gl_FrontFacing ? vColor : vBackColor' : 'vColor'}, c = primary, t;
  ${f.units.map((unit, u) => (unit ? `t = texture(uTexture${u}, ${unit.oneDimensional ? `vec2(vTexCoord${u}.x / vTexCoord${u}.w, 0.5)` : `vTexCoord${u}.xy / vTexCoord${u}.w`});
  ${environment(unit, u)}` : '')).join('\n  ')}
  ${fog(f.fog, 'vFog')}
  ${alphaTest(f.alphaFunc)}
  ${f.logicColor === 'inverted' ? 'c.rgb = 1.0 - c.rgb;' : f.logicColor ? 'c.rgb = vec3(1.0);' : ''}
  color = c;
}`;
}

/** A picture put on the window by glDrawPixels, glBitmap, glCopyPixels or the accumulation buffer */
export const PICTURE_COLORS = 0, PICTURE_DEPTHS = 1, PICTURE_BITS = 2;
export const pictureVertexShader = `${HEADER}
uniform vec4 uRect;
uniform float uDepth;
out vec2 vAt;
void main() {
  vAt = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4(mix(uRect.xy, uRect.zw, vAt), uDepth, 1.0);
}`;
export const pictureFragmentShader = (kind: number, fogMode: number, alphaFunc: number): string => `${HEADER}
in vec2 vAt;
uniform sampler2D uPicture;
uniform vec4 uColor;
uniform float uDistance, uAlphaRef;
uniform int uBit;
uniform vec3 uFog, uFogColor;
out vec4 color;
void main() {
  ivec2 size = textureSize(uPicture, 0);
  vec4 texel = texelFetch(uPicture, min(ivec2(vAt * vec2(size)), size - 1), 0);
  vec4 c = ${kind === PICTURE_COLORS ? 'texel' : 'uColor'};
  ${kind === PICTURE_BITS ? 'if ((int(texel.r * 255.0 + 0.5) & uBit) == 0) discard;' : ''}
  ${kind === PICTURE_DEPTHS ? 'gl_FragDepth = clamp(texel.r, 0.0, 1.0);' : ''}
  ${fog(fogMode, 'uDistance')}
  ${alphaTest(alphaFunc)}
  color = c;
}`;
/** Depths as the bytes of a colour, so that they can be read */
export const depthFragmentShader = `${HEADER}
in vec2 vAt;
uniform highp sampler2D uPicture;
out vec4 color;
void main() {
  uint depth = uint(texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0).r * 16777215.0 + 0.5);
  color = vec4(depth & 255u, depth >> 8 & 255u, depth >> 16 & 255u, 255u) / 255.0;
}`;
