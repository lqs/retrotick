import { ALU_FUNCTIONS } from './shader-alu';
import { Usage, varyingName, type TranslatedShader } from './shader-glsl';

const HEADER = `#version 300 es
precision highp float;
precision highp int;
${ALU_FUNCTIONS}
`;

/** D3DCMPFUNC, as the condition under which a pixel is kept */
const ALPHA_TESTS = ['', 'false', 'a < ref', 'a == ref', 'a <= ref', 'a > ref', 'a != ref', 'a >= ref', ''];

/** D3DFOGMODE */
export const FogMode = { none: 0, exp: 1, exp2: 2, linear: 3 } as const;

export interface VertexVariant {
  /** Attributes stored as D3DCOLOR, whose bytes are in the order blue, green, red, alpha */
  colorInputs: number;
  /** Values the pixel shader reads */
  varyings: Set<string>;
}

export function vertexSource(shader: TranslatedShader, { colorInputs, varyings }: VertexVariant): string {
  const names = new Set([...shader.varyings, ...varyings]);
  const colors = [0, 1].map(i => varyingName(Usage.color, i)).filter(name => shader.varyings.has(name));
  return [
    HEADER, 'uniform vec2 halfPixel;', 'uniform float pointSize;',
    ...[...names].map(name => `out vec4 ${name};`), 'out float v_fog;',
    'vec4 oPos = vec4(0.0);', 'float o_fog = 1.0, o_size = 1.0;',
    shader.globals, shader.code,
    'void main() {',
    ...shader.inputs.map(({ register: r }) => `  v${r} = in${r}${colorInputs & (1 << r) ? '.zyxw' : ''};`),
    ...[...names].map(name => `  ${name} = vec4(0.0);`),
    '  shader();',
    ...(shader.major < 3 ? colors.map(name => `  ${name} = clamp(${name}, 0.0, 1.0);`) : []),
    '  v_fog = clamp(o_fog, 0.0, 1.0);',
    `  gl_PointSize = ${shader.writesPointSize ? 'o_size' : 'pointSize'};`,
    // Pixels are centered on whole numbers, lines counted from the top, and depth begins at 0
    '  gl_Position = vec4(oPos.x + halfPixel.x * oPos.w, halfPixel.y * oPos.w - oPos.y, oPos.z * 2.0 - oPos.w, oPos.w);',
    '}',
  ].join('\n');
}

export interface PixelVariant {
  /** Samplers whose textures hold sRGB colors */
  srgbSamplers: number;
  srgbWrite: boolean;
  /** D3DCMPFUNC, or 0 without a test */
  alphaTest: number;
  fog: boolean;
  /** How the pixel's fog is computed; none = by the vertex shader */
  fogMode: number;
  /** Fog follows the distance from the eye, not the depth */
  fogByDistance: boolean;
}

const SRGB_FUNCTIONS = `
vec4 fromSrgb(vec4 c) { return vec4(mix(c.rgb / 12.92, pow((max(c.rgb, 0.04045) + 0.055) / 1.055, vec3(2.4)), greaterThan(c.rgb, vec3(0.04045))), c.a); }
vec4 toSrgb(vec4 c) { vec3 v = clamp(c.rgb, 0.0, 1.0); return vec4(mix(v * 12.92, 1.055 * pow(max(v, 0.0031308), vec3(1.0 / 2.4)) - 0.055, greaterThan(v, vec3(0.0031308))), c.a); }`;

const FOG_FACTORS: Record<number, string> = {
  [FogMode.none]: 'v_fog',
  [FogMode.exp]: 'exp(-fogRange.z * depth)',
  [FogMode.exp2]: 'exp(-fogRange.z * fogRange.z * depth * depth)',
  [FogMode.linear]: '(fogRange.y - depth) / (fogRange.y - fogRange.x)',
};

export function pixelSource(shader: TranslatedShader, variant: PixelVariant): string {
  const { srgbSamplers, srgbWrite, alphaTest, fog, fogMode, fogByDistance } = variant;
  const first = shader.major < 2 ? 'r0' : 'oC0';
  const targets = shader.major < 2 ? [0] : [...shader.targets];
  const test = ALPHA_TESTS[alphaTest];
  return [
    HEADER, srgbSamplers || srgbWrite ? SRGB_FUNCTIONS : '',
    ...[...shader.samplers.keys()].map(i => `#define SAMPLE${i}(x) ${srgbSamplers & (1 << i) ? 'fromSrgb(x)' : '(x)'}`),
    'uniform float alphaRef;', 'uniform vec3 fogColor, fogRange;',
    ...[...shader.varyings].map(name => `in vec4 ${name};`), 'in float v_fog;',
    ...targets.map(i => `layout(location = ${i}) out vec4 out${i};`),
    shader.writesDepth ? 'float o_depth = 0.0;' : '',
    shader.globals, shader.code,
    'void main() {', '  shader();',
    ...(shader.major < 2 ? [`  ${first} = clamp(${first}, 0.0, 1.0);`] : []),
    ...(test ? [`  float a = floor(clamp(${first}.a, 0.0, 1.0) * 255.0 + 0.5), ref = alphaRef;`, `  if (!(${test})) discard;`] : []),
    ...(fog ? [`  float depth = ${fogByDistance ? '1.0 / gl_FragCoord.w' : 'gl_FragCoord.z'};`, `  ${first}.rgb = mix(fogColor, ${first}.rgb, clamp(${FOG_FACTORS[fogMode]}, 0.0, 1.0));`] : []),
    ...targets.map(i => {
      const value = shader.major < 2 ? 'r0' : `oC${i}`;
      return `  out${i} = ${srgbWrite ? `toSrgb(${value})` : value};`;
    }),
    shader.writesDepth ? '  gl_FragDepth = o_depth;' : '',
    '}',
  ].join('\n');
}
