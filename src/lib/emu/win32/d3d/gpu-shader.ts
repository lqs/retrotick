import { COMPARE, FOG_MODE, TEXTURE_ARG as ARG, TEXTURE_OP as OP } from './constants';

/** What of a texture stage the shader depends on */
export interface StageKey {
  colorOp: number; colorArg1: number; colorArg2: number; alphaOp: number; alphaArg1: number; alphaArg2: number;
  coordinates: number; textured: boolean; hasAlpha: boolean; keyed: boolean; nearest: boolean; borderU: boolean; borderV: boolean;
}
export interface ShaderKey {
  sets: number; stages: StageKey[]; flat: boolean; specular: boolean;
  fog: 'none' | 'vertex' | 'table'; fogMode: number; fogByW: boolean; alphaFunc: number;
}

const COMPARISONS: Record<number, string> = {
  [COMPARE.less]: '<', [COMPARE.equal]: '==', [COMPARE.lessEqual]: '<=', [COMPARE.greater]: '>', [COMPARE.notEqual]: '!=', [COMPARE.greaterEqual]: '>=',
};

/** What an operation makes of the arguments a and b, the texture t and the color so far c */
const OPERATIONS: Record<number, string> = {
  [OP.selectArg1]: 'a', [OP.selectArg2]: 'b', [OP.modulate]: 'a * b', [OP.modulate2x]: 'a * b * 2.0', [OP.modulate4x]: 'a * b * 4.0',
  [OP.add]: 'a + b', [OP.addSigned]: 'a + b - 0.5', [OP.addSigned2x]: '(a + b - 0.5) * 2.0', [OP.subtract]: 'a - b', [OP.addSmooth]: 'a + b - a * b',
  [OP.blendDiffuseAlpha]: 'mix(b, a, diffuse.a)', [OP.blendTextureAlpha]: 'mix(b, a, t.a)', [OP.blendFactorAlpha]: 'mix(b, a, factor.a)',
  [OP.blendTextureAlphaPm]: 'a + b * (1.0 - t.a)', [OP.blendCurrentAlpha]: 'mix(b, a, c.a)',
  [OP.modulateAlphaAddColor]: 'a + a.a * b', [OP.modulateColorAddAlpha]: 'a * b + a.a',
  [OP.modulateInvAlphaAddColor]: '(1.0 - a.a) * b + a', [OP.modulateInvColorAddAlpha]: '(1.0 - a) * b + a.a',
  [OP.dotProduct3]: 'vec4(4.0 * dot(a.rgb - 0.5, b.rgb - 0.5))',
};
export const SUPPORTED_OPERATIONS = [OP.disable, ...Object.keys(OPERATIONS).map(Number)];

function argument(which: number): string {
  const kind = which & ARG.mask;
  let text = kind === ARG.diffuse ? 'diffuse' : kind === ARG.texture ? 't' : kind === ARG.factor ? 'factor' : kind === ARG.specular ? 'shine' : 'c';
  if (which & ARG.alphaReplicate) text += '.aaaa';
  return which & ARG.complement ? `(1.0 - ${text})` : text;
}

const uses = (op: number, ...args: number[]): boolean => [OP.blendTextureAlpha, OP.blendTextureAlphaPm].includes(op) || args.some(arg => (arg & ARG.mask) === ARG.texture);

function stageSource(stage: StageKey, i: number, sets: number): string {
  const { colorOp, alphaOp } = stage;
  // Without its texture a stage leaves the color as it is
  if (!stage.textured && (uses(colorOp, stage.colorArg1, stage.colorArg2))) return '';
  const coordinates = stage.coordinates < sets ? `uv${stage.coordinates}` : 'vec2(0.0)';
  const lines = ['{ vec4 t = vec4(1.0);'];
  if (stage.textured) {
    lines.push(`vec2 at = ${coordinates};`);
    if (stage.keyed) lines.push(`if (texelFetch(texture${i}, cellOf(at, textureSize(texture${i}, 0), modes[${i}]), 0).a == 0.0) discard;`);
    // Keeps coordinates that fall between two texels from going to either by chance
    if (stage.nearest) lines.push(`at += ${(1 / 512).toFixed(8)} / vec2(textureSize(texture${i}, 0));`);
    lines.push(`t = texture(texture${i}, at, lodBias[${i}]);`);
    if (!stage.hasAlpha) lines.push('t.a = 1.0;');
    const outside = [stage.borderU && '(at.x < 0.0 || at.x >= 1.0)', stage.borderV && '(at.y < 0.0 || at.y >= 1.0)'].filter(Boolean).join(' || ');
    if (outside) lines.push(`if (${outside}) t = border[${i}];`);
  }
  const apply = (op: number, one: number, two: number): string => `{ vec4 a = ${argument(one)}, b = ${argument(two)}; r = ${OPERATIONS[op] ?? 'a'}; }`;
  lines.push('vec4 r = c, next = c;', apply(colorOp, stage.colorArg1, stage.colorArg2), 'next.rgb = r.rgb;');
  if (colorOp === OP.dotProduct3) lines.push('next.a = r.a;');
  else if (alphaOp !== OP.disable) lines.push(apply(alphaOp, stage.alphaArg1, stage.alphaArg2), 'next.a = r.a;');
  lines.push('c = clamp(next, 0.0, 1.0); }');
  return lines.join('\n');
}

const numbers = (count: number): number[] => Array.from({ length: count }, (_, i) => i);

export function shaderSources(key: ShaderKey): { vertex: string; fragment: string } {
  const { sets, stages } = key, flat = key.flat ? 'flat ' : '';
  const vertex = `#version 300 es
layout(location = 0) in vec4 place;
layout(location = 1) in vec4 color0;
layout(location = 2) in vec4 color1;
${numbers(sets).map(i => `layout(location = ${3 + i}) in vec2 set${i}; out vec2 uv${i};`).join('\n')}
${flat}out vec4 diffuseColor; ${flat}out vec3 specularColor; out float clearness;
void main() {
  gl_Position = place; gl_PointSize = 1.0;
  diffuseColor = color0.bgra; specularColor = color1.bgr; clearness = color1.a;
  ${numbers(sets).map(i => `uv${i} = set${i};`).join(' ')}
}`;
  const fog = key.fogMode === FOG_MODE.linear ? '(fogRange.y - distance) / (fogRange.y - fogRange.x)'
    : key.fogMode === FOG_MODE.exp2 ? 'exp(-pow(distance * fogRange.z, 2.0))' : 'exp(-distance * fogRange.z)';
  const fragment = `#version 300 es
precision highp float; precision highp int;
${numbers(sets).map(i => `in vec2 uv${i};`).join(' ')}
${flat}in vec4 diffuseColor; ${flat}in vec3 specularColor; in float clearness;
uniform vec4 factor; uniform vec3 fogColor; uniform vec3 fogRange; uniform int alphaReference;
uniform vec4 border[8]; uniform ivec2 modes[8]; uniform float lodBias[8];
${stages.map((stage, i) => (stage.textured ? `uniform sampler2D texture${i};` : '')).join(' ')}
out vec4 result;
int cell(float place, int size, int mode) {
  int at = int(floor(place * float(size) + ${(1 / 512).toFixed(8)}));
  if (mode == 2) { at = ((at % (2 * size)) + 2 * size) % (2 * size); return at < size ? at : 2 * size - 1 - at; }
  if (mode == 3 || mode == 4) return clamp(at, 0, size - 1);
  return ((at % size) + size) % size;
}
ivec2 cellOf(vec2 at, ivec2 size, ivec2 mode) { return ivec2(cell(at.x, size.x, mode.x), cell(at.y, size.y, mode.y)); }
void main() {
  vec4 diffuse = diffuseColor, shine = vec4(specularColor, 1.0), c = diffuse;
  ${stages.map((stage, i) => stageSource(stage, i, sets)).join('\n')}
  ${COMPARISONS[key.alphaFunc] ? `if (!(int(c.a * 255.0 + 0.5) ${COMPARISONS[key.alphaFunc]} alphaReference)) discard;` : key.alphaFunc === COMPARE.never ? 'discard;' : ''}
  ${key.specular ? 'c.rgb = min(c.rgb + specularColor, 1.0);' : ''}
  ${key.fog === 'vertex' ? 'c.rgb = mix(fogColor, c.rgb, clamp(clearness, 0.0, 1.0));' : ''}
  ${key.fog === 'table' ? `float distance = ${key.fogByW ? '1.0 / gl_FragCoord.w' : 'gl_FragCoord.z'}; c.rgb = mix(fogColor, c.rgb, clamp(${fog}, 0.0, 1.0));` : ''}
  result = c;
}`;
  return { vertex, fragment };
}

/** Copies a picture, optionally leaving out the texels without alpha */
export const COPY_SOURCES = {
  vertex: `#version 300 es
uniform vec4 to; uniform vec4 from; out vec2 uv;
void main() { vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1); uv = mix(from.xy, from.zw, corner); gl_Position = vec4(mix(to.xy, to.zw, corner), 0.0, 1.0); }`,
  fragment: `#version 300 es
precision highp float; uniform sampler2D source; uniform bool keyed; in vec2 uv; out vec4 result;
void main() {
  ivec2 size = textureSize(source, 0);
  result = texelFetch(source, clamp(ivec2(floor(uv + 0.001)), ivec2(0), size - 1), 0);
  if (keyed && result.a == 0.0) discard;
  result.a = 1.0;
}`,
};

export function buildProgram(gl: WebGL2RenderingContext, sources: { vertex: string; fragment: string }): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, sources.vertex], [gl.FRAGMENT_SHADER, sources.fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const logs = gl.getAttachedShaders(program)!.map(shader => gl.getShaderInfoLog(shader)).join('\n');
    console.warn(`[D3D] Shader error: ${gl.getProgramInfoLog(program)}\n${logs}\n${sources.fragment}`);
  }
  return program;
}
