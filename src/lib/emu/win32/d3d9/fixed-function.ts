import { RS, TS, TSS } from './constants';
import { bitsToFloat, STAGES, type DeviceState } from './device-state';
import { colorOf } from './gl-state';
import { SamplerType, Usage, varyingName, type Input, type TranslatedShader } from './shader-glsl';
import type { VertexElement } from './vertex-format';

const EMPTY = {
  major: 1, floatCount: 0, usesInts: false, usesBools: false, overrides: null, targets: new Set<number>(), writesDepth: false,
  writesPointSize: false, writesFog: false, usesBump: false,
};
const MAX_LIGHTS = 8, LIGHT_VECTORS = 7;
/** Bits of D3DTSS_TCI_*: where the coordinates of a stage come from */
const Tci = { normal: 1, position: 2, reflection: 3 } as const;
const LightType = { point: 1, spot: 2, directional: 3 } as const;
const COLOR = [varyingName(Usage.color, 0), varyingName(Usage.color, 1)];
const D3DTTFF_PROJECTED = 0x100;

function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return out;
}

const enabledLights = (state: DeviceState): NonNullable<DeviceState['lights'][number]>[] =>
  state.lights.filter(light => light?.enabled).slice(0, MAX_LIGHTS) as NonNullable<DeviceState['lights'][number]>[];
const floatsOf = (bytes: Uint8Array): Float32Array => new Float32Array(bytes.slice().buffer);

/** Lights as vectors: diffuse, specular, ambient, position and type, direction and range, falloff and attenuation, cone */
function lightVectors(state: DeviceState): Float32Array {
  const out = new Float32Array(MAX_LIGHTS * LIGHT_VECTORS * 4), view = state.transform(TS.view);
  const turn = ([x, y, z]: Float32Array, w: number): number[] => [0, 1, 2].map(i => x * view[i] + y * view[4 + i] + z * view[8 + i] + w * view[12 + i]);
  enabledLights(state).forEach(({ bytes }, i) => {
    const f = floatsOf(bytes), at = i * LIGHT_VECTORS * 4;
    out.set(f.subarray(1, 13), at);
    out.set([...turn(f.subarray(13, 16), 1), new Uint32Array(f.buffer)[0]], at + 12);
    out.set([...turn(f.subarray(16, 19), 0), f[19]], at + 16);
    out.set(f.subarray(20, 24), at + 20);
    out.set([Math.cos(f[24] / 2), Math.cos(f[25] / 2)], at + 24);
  });
  return out;
}

const LIGHTING = `
  vec3 lit = matEmissive.rgb, shine = vec3(0.0);
  lit += ambientLight.rgb * AMBIENT.rgb;
  for (int i = 0; i < LIGHTS; i++) {
    vec4 place = lights[i * 7 + 3], aim = lights[i * 7 + 4], fall = lights[i * 7 + 5], cone = lights[i * 7 + 6];
    vec3 to = place.w == ${LightType.directional}.0 ? -aim.xyz : place.xyz - eye.xyz;
    float far = length(to), strength = 1.0;
    to = far > 0.0 ? to / far : vec3(0.0);
    if (place.w != ${LightType.directional}.0) strength = far > aim.w ? 0.0 : 1.0 / max(fall.y + fall.z * far + fall.w * far * far, 1e-6);
    if (place.w == ${LightType.spot}.0) {
      float rho = dot(-to, normalize(aim.xyz));
      strength *= rho > cone.x ? 1.0 : rho <= cone.y ? 0.0 : pow((rho - cone.y) / max(cone.x - cone.y, 1e-6), fall.x);
    }
    float toward = max(dot(normal, to), 0.0);
    lit += strength * (lights[i * 7 + 2].rgb * AMBIENT.rgb + toward * lights[i * 7].rgb * DIFFUSE.rgb);
    vec3 halfway = normalize(to - (LOCAL ? normalize(eye.xyz) : vec3(0.0, 0.0, 1.0)));
    if (toward > 0.0 && matPower.x > 0.0) shine += strength * pow(max(dot(normal, halfway), 0.0), matPower.x) * lights[i * 7 + 1].rgb * SPECULAR.rgb;
  }
  ${COLOR[0]} = clamp(vec4(lit, DIFFUSE.a), 0.0, 1.0);
  ${COLOR[1]} = clamp(vec4(shine, 0.0), 0.0, 1.0);`;

/** What decides the text of the vertex shader */
export function fixedVertexKey(state: DeviceState, elements: VertexElement[]): string {
  const { render } = state, stages = Array.from({ length: STAGES }, (_, i) => `${state.stage(i, TSS.texCoordIndex)}.${state.stage(i, TSS.textureTransformFlags)}`);
  return ['V', ...elements.map(e => `${e.usage}.${e.usageIndex}.${e.type}`), ...stages, render[RS.lighting], render[RS.normalizeNormals], render[RS.localViewer], render[RS.colorVertex],
    render[RS.diffuseMaterialSource], render[RS.specularMaterialSource], render[RS.ambientMaterialSource], render[RS.emissiveMaterialSource], enabledLights(state).length].join();
}

/** Vertex shader for transformation and lighting without a shader of the program */
export function fixedVertexShader(state: DeviceState, elements: VertexElement[]): TranslatedShader {
  const { render } = state, inputs: Input[] = [], varyings = new Set<string>(), code: string[] = [];
  const use = (usage: number, usageIndex: number): string | null => {
    if (!elements.some(e => e.usage === usage && e.usageIndex === usageIndex)) return null;
    let input = inputs.find(i => i.usage === usage && i.usageIndex === usageIndex);
    if (!input) inputs.push(input = { register: inputs.length, usage, usageIndex });
    return `v${input.register}`;
  };
  const transformed = use(Usage.positionT, 0), normal = use(Usage.normal, 0);
  const diffuse = use(Usage.color, 0), specular = use(Usage.color, 1);
  COLOR.forEach(name => varyings.add(name));
  if (transformed) {
    code.push(`vec4 p = ${transformed}; float w = p.w == 0.0 ? 1.0 : 1.0 / p.w;`, 'vec4 eye = vec4(p.xyz, 1.0); vec3 normal = vec3(0.0);',
      'oPos = vec4((p.x - area.x) / area.z * 2.0 - 1.0, 1.0 - (p.y - area.y) / area.w * 2.0, p.z, 1.0) * w;');
  } else {
    code.push(`vec4 p = vec4((${use(Usage.position, 0) ?? 'vec4(0.0)'}).xyz, 1.0);`, 'vec4 eye = worldView * p; oPos = projection * eye;',
      `vec3 normal = ${normal ? `mat3(worldView) * ${normal}.xyz` : 'vec3(0.0)'};`);
    if (normal && render[RS.normalizeNormals]) code.push('normal = normalize(normal);');
  }
  if (render[RS.lighting] && !transformed) {
    const source = (state: number, material: string): string => (render[RS.colorVertex] && render[state] === 1 && diffuse) || (render[RS.colorVertex] && render[state] === 2 && specular) || material;
    code.push(LIGHTING.replace(/LIGHTS/g, String(enabledLights(state).length)).replace(/LOCAL/g, String(render[RS.localViewer] !== 0))
      .replace(/AMBIENT/g, source(RS.ambientMaterialSource, 'matAmbient')).replace(/DIFFUSE/g, source(RS.diffuseMaterialSource, 'matDiffuse'))
      .replace(/SPECULAR/g, source(RS.specularMaterialSource, 'matSpecular')).replace(/matEmissive/g, source(RS.emissiveMaterialSource, 'matEmissive')));
  } else code.push(`${COLOR[0]} = ${diffuse ?? 'vec4(1.0)'};`, `${COLOR[1]} = ${specular ?? 'vec4(0.0)'};`);

  for (let i = 0; i < STAGES; i++) {
    const index = state.stage(i, TSS.texCoordIndex), flags = state.stage(i, TSS.textureTransformFlags), name = varyingName(Usage.texcoord, i);
    const generated = index >>> 16, own = generated ? null : use(Usage.texcoord, index & 0xFFFF);
    if (!generated && !own) continue;
    varyings.add(name);
    const count = elements.find(e => e.usage === Usage.texcoord && e.usageIndex === (index & 0xFFFF))?.type ?? 3;
    let value = generated === Tci.normal ? 'vec4(normal, 1.0)' : generated === Tci.position ? 'vec4(eye.xyz, 1.0)'
      : generated === Tci.reflection ? 'vec4(reflect(normalize(eye.xyz), normal), 1.0)' : own!;
    // A coordinate that is missing counts as 1 in the matrix, right after the last one given
    if (flags & 0xFF && !transformed) value = `texture${i} * ${!generated && count === 1 ? `vec4(${value}.xy, 1.0, 1.0)` : value}`;
    code.push(`${name} = ${value};`);
    if (flags & D3DTTFF_PROJECTED && (flags & 0xFF) === 3) code.push(`${name}.w = ${name}.z;`);
  }
  if (transformed && specular) code.push(`o_fog = ${specular}.a;`);

  return {
    ...EMPTY, isPixel: false, inputs, varyings, samplers: new Map(), writesFog: true,
    globals: [
      'uniform mat4 worldView, projection;', 'uniform vec4 area, ambientLight, matDiffuse, matAmbient, matSpecular, matEmissive, matPower;',
      `uniform vec4 lights[${MAX_LIGHTS * LIGHT_VECTORS}];`, ...Array.from({ length: STAGES }, (_, i) => `uniform mat4 texture${i};`),
      ...inputs.map(({ register }) => `layout(location = ${register}) in vec4 in${register};\nvec4 v${register};`),
    ].join('\n'),
    code: ['void shader() {', ...code.map(line => '  ' + line), '}'].join('\n'),
    setUniforms: set => {
      const { viewport: v } = state, material = floatsOf(state.material);
      set.mat4('worldView', multiply(state.transform(TS.world), state.transform(TS.view)));
      set.mat4('projection', state.transform(TS.projection));
      for (let i = 0; i < STAGES; i++) set.mat4(`texture${i}`, state.transform(TS.texture0 + i));
      set.vec4('area', Float32Array.of(v.x, v.y, v.width, v.height));
      set.vec4('ambientLight', Float32Array.from(colorOf(state.render[RS.ambient])));
      ['matDiffuse', 'matAmbient', 'matSpecular', 'matEmissive'].forEach((name, i) => set.vec4(name, material.subarray(i * 4, i * 4 + 4)));
      set.vec4('matPower', Float32Array.of(material[16], 0, 0, 0));
      set.vec4('lights', lightVectors(state));
    },
  };
}

const Operation = { disable: 1, bump: 22, bumpLuminance: 23, dot3: 24 } as const;

/** Value of a texture stage from its arguments a, b and c */
const OPERATIONS: Record<number, string> = {
  2: 'a', 3: 'b', 4: 'a * b', 5: 'a * b * 2.0', 6: 'a * b * 4.0', 7: 'a + b', 8: 'a + b - 0.5', 9: '(a + b - 0.5) * 2.0', 10: 'a - b', 11: 'a + b - a * b',
  12: 'mix(b, a, diffuse.a)', 13: 'mix(b, a, texel.a)', 14: 'mix(b, a, factor.a)', 15: 'a + b * (1.0 - texel.a)', 16: 'mix(b, a, current.a)',
  18: 'a + a.a * b', 19: 'a * b + a.a', 20: '(1.0 - a.a) * b + a', 21: '(1.0 - a) * b + a.a',
  24: 'vec4(4.0 * dot(a.rgb - 0.5, b.rgb - 0.5))', 25: 'c + a * b', 26: 'mix(b, a, c)',
};
const ARGUMENTS = ['diffuse', 'current', 'texel', 'factor', 'specular', 'temporary', 'constant'];

function argument(value: number): string {
  let text = ARGUMENTS[value & 0xF] ?? 'current';
  if (value & 0x20) text += '.aaaa';
  return value & 0x10 ? `(1.0 - ${text})` : text;
}

export function fixedPixelKey(state: DeviceState, samplerTypes: number[]): string {
  const parts: number[] = [state.render[RS.specularEnable], ...samplerTypes.slice(0, STAGES)];
  for (let i = 0; i < STAGES && state.stage(i, TSS.colorOp) !== Operation.disable; i++) {
    for (const s of [TSS.colorOp, TSS.colorArg0, TSS.colorArg1, TSS.colorArg2, TSS.alphaOp, TSS.alphaArg0, TSS.alphaArg1, TSS.alphaArg2, TSS.resultArg]) parts.push(state.stage(i, s));
    parts.push(state.stage(i, TSS.textureTransformFlags) & D3DTTFF_PROJECTED);
  }
  return 'P' + parts.join();
}

/** Pixel shader for the texture stages */
export function fixedPixelShader(state: DeviceState, samplerTypes: number[]): TranslatedShader {
  const samplers = new Map<number, number>(), varyings = new Set(COLOR), code: string[] = [];
  code.push(`vec4 diffuse = ${COLOR[0]}, specular = ${COLOR[1]}, current = diffuse, temporary = vec4(0.0), texel = vec4(1.0), constant, a, b, c, value;`);
  for (let i = 0; i < STAGES; i++) {
    const op = state.stage(i, TSS.colorOp), alphaOp = state.stage(i, TSS.alphaOp);
    if (op === Operation.disable) break;
    const type = samplerTypes[i];
    if (type) {
      const name = varyingName(Usage.texcoord, i), axes = type === SamplerType.flat ? 'xy' : 'xyz';
      samplers.set(i, type);
      varyings.add(name);
      const projected = state.stage(i, TSS.textureTransformFlags) & D3DTTFF_PROJECTED && type !== SamplerType.cube ? ` / ${name}.w` : '';
      code.push(`texel = SAMPLE${i}(texture(s${i}, ${name}.${axes}${projected}));`);
    } else code.push('texel = vec4(1.0);');
    code.push(`constant = constants[${i}];`);
    const compute = (operation: number, [arg0, arg1, arg2]: number[]): void => {
      code.push(`c = ${argument(state.stage(i, arg0))}; a = ${argument(state.stage(i, arg1))}; b = ${argument(state.stage(i, arg2))};`);
      code.push(`value = clamp(${OPERATIONS[operation] ?? 'current'}, 0.0, 1.0);`);
    };
    const result = state.stage(i, TSS.resultArg) === 5 ? 'temporary' : 'current';
    compute(op, [TSS.colorArg0, TSS.colorArg1, TSS.colorArg2]);
    code.push('vec4 result' + i + ' = value;');
    if (op !== Operation.dot3) {
      if (alphaOp === Operation.disable) code.push(`result${i}.a = current.a;`);
      else { compute(alphaOp, [TSS.alphaArg0, TSS.alphaArg1, TSS.alphaArg2]); code.push(`result${i}.a = value.a;`); }
    }
    code.push(`${result} = result${i};`);
  }
  if (state.render[RS.specularEnable]) code.push('current.rgb += specular.rgb;');
  code.push('r0 = current;');
  return {
    ...EMPTY, isPixel: true, inputs: [], varyings, samplers,
    globals: ['vec4 r0;', 'uniform vec4 factor;', `uniform vec4 constants[${STAGES}];`,
      ...[...samplers].map(([i, type]) => `uniform ${type === SamplerType.cube ? 'samplerCube' : type === SamplerType.volume ? 'highp sampler3D' : 'sampler2D'} s${i};`)].join('\n'),
    code: ['void shader() {', ...code.map(line => '  ' + line), '}'].join('\n'),
    setUniforms: set => {
      set.vec4('factor', Float32Array.from(colorOf(state.render[RS.textureFactor])));
      set.vec4('constants', Float32Array.from(Array.from({ length: STAGES }, (_, i) => colorOf(state.stage(i, TSS.constant))).flat()));
    },
  };
}

export const pointSizeOf = (state: DeviceState): number => bitsToFloat(state.render[RS.pointSize]);
