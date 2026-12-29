import { Op, Reg, type Declaration, type Dest, type Instruction, type ParsedShader, type Source } from './shader-parse';
import { aluExpression } from './shader-alu';

/** D3DDECLUSAGE */
export const Usage = { position: 0, normal: 3, pointSize: 4, texcoord: 5, positionT: 9, color: 10, fog: 11, depth: 12 } as const;

/** D3DSAMPLER_TEXTURE_TYPE */
export const SamplerType = { unknown: 0, flat: 2, cube: 3, volume: 4 } as const;
const GLSL_SAMPLER: Record<number, string> = { [SamplerType.flat]: 'sampler2D', [SamplerType.cube]: 'samplerCube', [SamplerType.volume]: 'sampler3D' };

export interface UniformSetter {
  vec4(name: string, values: Float32Array): void;
  mat4(name: string, values: Float32Array): void;
}

export interface Input { register: number; usage: number; usageIndex: number }

/** A shader as GLSL, before the parts that depend on render states are added */
export interface TranslatedShader {
  isPixel: boolean;
  major: number;
  /** Vertex shader: the attributes it reads */
  inputs: Input[];
  /** Names of the values that pass from the vertex to the pixel shader */
  varyings: Set<string>;
  /** Uniforms and globals */
  globals: string;
  /** Function `shader()` with the instructions, after its subroutines */
  code: string;
  samplers: Map<number, number>;
  /** Float constants read, or all of them if they are read by index */
  floatCount: number;
  usesInts: boolean;
  usesBools: boolean;
  /** Constants set by the shader itself and read by index */
  overrides: Map<number, Float32Array> | null;
  targets: Set<number>;
  writesDepth: boolean;
  writesPointSize: boolean;
  writesFog: boolean;
  usesBump: boolean;
  /** Set the uniforms that only this shader has */
  setUniforms?: (set: UniformSetter) => void;
}

export interface TranslateOptions {
  /** Kinds of the bound textures, which shader model 1 does not declare */
  samplerTypes?: (index: number) => number;
  /** Coordinates that model 1 divides by their last component */
  projected?: number;
}

const MASKS = 'xyzw';
const VERTEX_FLOATS = 256, PIXEL_FLOATS = 224;
const COMPARISONS = ['', '>', '==', '>=', '<', '!=', '<='];
const COMPARE_FUNCTIONS = ['', 'greaterThan', 'equal', 'greaterThanEqual', 'lessThan', 'notEqual', 'lessThanEqual'];
const TEXLD_PROJECT = 1, TEXLD_BIAS = 2;
const Modifier = { none: 0, neg: 1, bias: 2, biasNeg: 3, sign: 4, signNeg: 5, complement: 6, x2: 7, x2Neg: 8, divZ: 9, divW: 10, abs: 11, absNeg: 12, not: 13 } as const;

export const varyingName = (usage: number, index: number): string => `v_${usage}_${index}`;

const float = (value: number): string => {
  if (!Number.isFinite(value)) return value > 0 ? '3.4e38' : value < 0 ? '-3.4e38' : '0.0';
  const text = String(value);
  return /[.e]/.test(text) ? text : text + '.0';
};
const maskOf = (mask: number): string => [...MASKS].filter((_, i) => mask & (1 << i)).join('');
const vector = (values: ArrayLike<number>): string => `vec4(${Array.from(values, float).join(', ')})`;

class Translator {
  private readonly body: string[] = [];
  private readonly functions: string[] = [];
  private lines = this.body;
  private readonly temps = new Set<string>();
  private readonly inputs = new Map<number, Declaration>();
  private readonly outputs = new Map<number, Declaration[]>();
  private depth = 0;
  private usesRelative = false;
  private maxFloat = -1;
  readonly result: TranslatedShader;

  constructor(private readonly shader: ParsedShader, private readonly options: TranslateOptions) {
    this.result = {
      isPixel: shader.isPixel, major: shader.major, inputs: [], varyings: new Set(), globals: '', code: '', samplers: new Map(),
      floatCount: 0, usesInts: false, usesBools: false, overrides: null, targets: new Set(), writesDepth: false, writesPointSize: false, writesFog: false, usesBump: false,
    };
  }

  run(): TranslatedShader {
    const { shader, result } = this;
    for (const d of shader.declarations) {
      if (d.reg.type === Reg.sampler) result.samplers.set(d.reg.index, d.samplerType);
      else if (d.reg.type === Reg.input) this.inputs.set(d.reg.index, d);
      else if (!shader.isPixel && d.reg.type === Reg.texcoordOut) this.outputs.set(d.reg.index, [...this.outputs.get(d.reg.index) ?? [], d]);
    }
    if (!shader.isPixel) result.inputs = [...this.inputs].map(([register, d]) => ({ register, usage: d.usage, usageIndex: d.usageIndex }));
    // Whether constants are read by index decides how every other one is read
    this.usesRelative = shader.instructions.some(i => i.sources.some(s => s.type === Reg.constant && s.relative));
    for (const instruction of shader.instructions) this.instruction(instruction);
    if (this.usesRelative) {
      this.maxFloat = (shader.isPixel ? PIXEL_FLOATS : VERTEX_FLOATS) - 1;
      if (shader.floats.size) result.overrides = shader.floats;
    }
    result.floatCount = this.maxFloat + 1;
    this.finish();
    return result;
  }

  private finish(): void {
    const { shader, result } = this, prefix = shader.isPixel ? 'p' : 'v';
    const globals: string[] = [];
    if (result.floatCount) globals.push(`uniform vec4 ${prefix}c[${result.floatCount}];`);
    if (result.usesInts) globals.push(`uniform ivec4 ${prefix}i[16];`);
    if (result.usesBump) globals.push('uniform vec4 bump[8];', 'uniform vec2 luminance[8];');
    if (result.usesBools) globals.push(`uniform int ${prefix}b[16];`);
    for (const [index, type] of result.samplers) globals.push(`uniform highp ${GLSL_SAMPLER[type] ?? GLSL_SAMPLER[SamplerType.flat]} s${index};`);
    if (!shader.isPixel) for (const { register } of result.inputs) globals.push(`layout(location = ${register}) in vec4 in${register};`, `vec4 v${register};`);
    for (const name of this.temps) globals.push(`vec4 ${name} = vec4(0.0);`);
    globals.push('ivec4 a0 = ivec4(0);', 'int aL = 0;', 'bvec4 p0 = bvec4(false);');
    result.globals = globals.join('\n');
    // Subroutines may call those that follow them
    const prototypes = [...this.functions.join('\n').matchAll(/^void l\d+\(\)/gm)].map(m => m[0] + ';');
    result.code = [...prototypes, ...this.functions, 'void shader() {', ...this.body, '}'].join('\n');
  }

  emit(line: string): void { this.lines.push('  '.repeat(this.depth + 1) + line); }
  temp(name: string): string { this.temps.add(name); return name; }

  /** Name of a value handed over between the shaders */
  private varying(usage: number, index: number): string {
    const name = varyingName(usage, index);
    this.result.varyings.add(name);
    return name;
  }

  private register(type: number, index: number, source?: Source): string {
    const { shader, result } = this, { isPixel, major } = shader;
    switch (type) {
      case Reg.temp: return this.temp(`r${index}`);
      case Reg.input: {
        if (!isPixel) {
          if (!this.inputs.has(index)) { // vertex shader 1 without declarations
            this.inputs.set(index, { usage: 0, usageIndex: index, samplerType: 0, reg: { type, index, mask: 15, saturate: false, shift: 0 } });
            result.inputs.push({ register: index, usage: 0, usageIndex: index });
          }
          return `v${index}`;
        }
        if (major < 3) return this.varying(Usage.color, index);
        const d = this.inputs.get(index);
        return this.varying(d?.usage ?? Usage.texcoord, d?.usageIndex ?? index);
      }
      case Reg.constant: return this.constant(index, source);
      case Reg.address:
        if (!isPixel) return 'vec4(a0)';
        return major < 2 && shader.minor < 4 ? this.texture1(index) : this.varying(Usage.texcoord, index);
      case Reg.constInt: result.usesInts = true; return `vec4(${isPixel ? 'p' : 'v'}i[${index}])`;
      case Reg.misc: return index === 0 ? 'vec4(gl_FragCoord.xy - 0.5, 0.0, 0.0)' : 'vec4(gl_FrontFacing ? 1.0 : -1.0)';
      case Reg.loop: return 'vec4(aL)';
      case Reg.sampler: return `s${index}`;
    }
    return 'vec4(0.0)';
  }

  /** Texture register of pixel shaders 1.1 to 1.3: first the coordinates, then what was sampled */
  texture1(index: number): string { return this.temp(`t${index}`); }
  coordinate(index: number): string { return this.varying(Usage.texcoord, index); }

  private constant(index: number, source?: Source): string {
    const { shader } = this, name = shader.isPixel ? 'pc' : 'vc';
    if (source?.relative) {
      const { type, component } = source.relative;
      const offset = type === Reg.loop ? 'aL' : `a0.${MASKS[component]}`;
      return `${name}[clamp(${offset} + ${index}, 0, ${(shader.isPixel ? PIXEL_FLOATS : VERTEX_FLOATS) - 1})]`;
    }
    const own = shader.floats.get(index);
    if (own) return vector(own);
    this.maxFloat = Math.max(this.maxFloat, index);
    return `${name}[${index}]`;
  }

  bool(source: Source): string {
    const own = this.shader.bools.get(source.index);
    let text: string;
    if (source.type === Reg.predicate) text = `p0.${MASKS[source.swizzle & 3]}`;
    else if (own !== undefined) text = String(own);
    else { this.result.usesBools = true; text = `(${this.shader.isPixel ? 'p' : 'v'}b[${source.index}] != 0)`; }
    return source.modifier === Modifier.not ? `!${text}` : text;
  }

  private int(source: Source): string {
    const own = this.shader.ints.get(source.index);
    if (own) return `ivec4(${[...own].join(', ')})`;
    this.result.usesInts = true;
    return `${this.shader.isPixel ? 'p' : 'v'}i[${source.index}]`;
  }

  /** A source operand as a vec4 expression */
  source(source: Source): string {
    let text = this.register(source.type, source.index, source);
    if (source.modifier === Modifier.divZ) text = `(${text} / ${text}.z)`;
    if (source.modifier === Modifier.divW) text = `(${text} / ${text}.w)`;
    if (source.swizzle !== 0xE4) text += '.' + [0, 2, 4, 6].map(bit => MASKS[(source.swizzle >>> bit) & 3]).join('');
    switch (source.modifier) {
      case Modifier.neg: return `(-${text})`;
      case Modifier.bias: return `(${text} - 0.5)`;
      case Modifier.biasNeg: return `(0.5 - ${text})`;
      case Modifier.sign: return `(${text} * 2.0 - 1.0)`;
      case Modifier.signNeg: return `(1.0 - ${text} * 2.0)`;
      case Modifier.complement: return `(1.0 - ${text})`;
      case Modifier.x2: return `(${text} * 2.0)`;
      case Modifier.x2Neg: return `(${text} * -2.0)`;
      case Modifier.abs: return `abs(${text})`;
      case Modifier.absNeg: return `(-abs(${text}))`;
    }
    return text;
  }

  /** Assign to a register, which takes the components of its mask */
  assign(dest: Dest, value: string, predicate?: Source): void {
    const mask = maskOf(dest.mask), masked = dest.mask === 0xF;
    let text = value;
    if (dest.shift) text = `(${text} * ${float(2 ** dest.shift)})`;
    if (dest.saturate) text = `clamp(${text}, 0.0, 1.0)`;
    if (dest.type === Reg.address && !this.shader.isPixel) {
      const rounded = this.shader.major < 2 ? `floor(${text})` : `floor(${text} + 0.5)`;
      this.emit(`a0.${mask} = ivec4(${rounded}).${mask};`);
      return;
    }
    for (const name of this.destinations(dest)) {
      const scalar = name.startsWith('o_');
      if (scalar) this.emit(`${name} = (${text}).${mask[0] ?? 'x'};`);
      else if (predicate) {
        const chosen = `mix(${name}, ${text}, ${this.predicateMask(predicate)})`;
        this.emit(`${name}${masked ? '' : '.' + mask} = ${masked ? chosen : `(${chosen}).${mask}`};`);
      } else this.emit(masked ? `${name} = ${text};` : `${name}.${mask} = (${text}).${mask};`);
    }
  }

  private predicateMask(p: Source): string {
    const text = `p0.${[0, 2, 4, 6].map(bit => MASKS[(p.swizzle >>> bit) & 3]).join('')}`;
    return p.modifier === Modifier.not ? `not(${text})` : text;
  }

  private destinations({ type, index }: Dest): string[] {
    const { shader, result } = this;
    switch (type) {
      case Reg.temp: return [this.temp(`r${index}`)];
      case Reg.address: return [this.texture1(index)];
      case Reg.target: result.targets.add(index); return [this.temp(`oC${index}`)];
      case Reg.depthOut: result.writesDepth = true; return ['o_depth'];
      case Reg.rasterizer:
        if (index === 0) return ['oPos'];
        if (index === 1) { result.writesFog = true; return ['o_fog']; }
        result.writesPointSize = true;
        return ['o_size'];
      case Reg.colorOut: return [this.varying(Usage.color, index)];
      case Reg.texcoordOut: {
        if (shader.major < 3) return [this.varying(Usage.texcoord, index)];
        return (this.outputs.get(index) ?? []).map(({ usage, usageIndex }) => {
          if (usage === Usage.position && usageIndex === 0) return 'oPos';
          if (usage === Usage.fog) { result.writesFog = true; return 'o_fog'; }
          if (usage === Usage.pointSize) { result.writesPointSize = true; return 'o_size'; }
          return this.varying(usage, usageIndex);
        });
      }
    }
    return [this.temp(`unused${type}_${index}`)];
  }

  sample(index: number, coordinate: string, kind: 'plain' | 'projected' | 'bias' | 'lod' | 'gradient' = 'plain', gradients = ''): string {
    const { result, options } = this;
    let type = result.samplers.get(index);
    if (type === undefined) result.samplers.set(index, type = options.samplerTypes?.(index) || SamplerType.flat);
    const axes = type === SamplerType.cube || type === SamplerType.volume ? 'xyz' : 'xy', c = `(${coordinate})`;
    const at = kind === 'projected' ? `${c}.${axes} / ${c}.w` : `${c}.${axes}`;
    const call = kind === 'lod' ? `textureLod(s${index}, ${at}, ${c}.w)`
      : kind === 'bias' ? `texture(s${index}, ${at}, ${c}.w)`
      : kind === 'gradient' ? `textureGrad(s${index}, ${at}, ${gradients.replace(/AXES/g, axes)})`
      : `texture(s${index}, ${at})`;
    return `SAMPLE${index}(${call})`;
  }

  private instruction(i: Instruction): void {
    const { dest, sources } = i;
    if (this.flow(i) || !dest) return;
    if (i.op === Op.texkill) {
      const value = dest.type === Reg.temp ? this.temp(`r${dest.index}`)
        : this.coordinate(dest.index);
      this.emit(this.shader.major < 2 ? `if (any(lessThan(${value}.xyz, vec3(0.0)))) discard;`
        : `if (any(lessThan(mix(vec4(1.0), ${value}, bvec4(${[1, 2, 4, 8].map(bit => (dest.mask & bit) !== 0).join(', ')})), vec4(0.0)))) discard;`);
      return;
    }
    if (i.op === Op.setp) {
      this.emit(`p0 = ${COMPARE_FUNCTIONS[i.control & 7]}(${this.source(sources[0])}, ${this.source(sources[1])});`);
      return;
    }
    const value = this.textureValue(i) ?? aluExpression(i, sources.map(s => this.source(s)), this.shader, (s, row) => this.source({ ...s, index: s.index + row }));
    if (value === null) { this.emit(`// unsupported instruction ${i.op}`); return; }
    if (value !== '') this.assign(dest, value, i.predicate);
  }

  private textureValue(i: Instruction): string | null {
    const { shader } = this, [first, second, third, fourth] = i.sources;
    if (shader.major < 2 && shader.isPixel) return this.texture1Value(i);
    if (i.op === Op.tex) {
      return this.sample(second.index, this.source(first), i.control & TEXLD_PROJECT ? 'projected' : i.control & TEXLD_BIAS ? 'bias' : 'plain');
    }
    if (i.op === Op.texldl) return this.sample(second.index, this.source(first), 'lod');
    if (i.op === Op.texldd) return this.sample(second.index, this.source(first), 'gradient', `(${this.source(third)}).AXES, (${this.source(fourth)}).AXES`);
    return null;
  }

  /** Texture instructions of pixel shader 1 */
  private texture1Value(i: Instruction): string | null {
    const { shader } = this, dest = i.dest!, n = dest.index, [first] = i.sources;
    const row = (index: number): string => `dot(${this.coordinate(index)}.xyz, (${this.source(first)}).xyz)`;
    const projected = (this.options.projected ?? 0) & (1 << n) ? 'projected' : 'plain';
    switch (i.op) {
      case Op.texcoord: return shader.minor >= 4 ? this.source(first) : `clamp(vec4(${this.coordinate(n)}.xyz, 1.0), 0.0, 1.0)`;
      case Op.tex: return shader.minor >= 4 ? this.sample(n, this.source(first)) : this.sample(n, this.coordinate(n), projected);
      case Op.texbem: case Op.texbeml: {
        this.result.usesBump = true;
        const d = `(${this.source(first)})`, at = `${this.coordinate(n)}${projected === 'projected' ? ` / ${this.coordinate(n)}.w` : ''}`;
        const moved = this.sample(n, `${at} + vec4(dot(${d}.xy, bump[${n}].xz), dot(${d}.xy, bump[${n}].yw), 0.0, 0.0)`);
        return i.op === Op.texbem ? moved : `(${moved} * (${d}.z * luminance[${n}].x + luminance[${n}].y))`;
      }
      case Op.texreg2ar: return this.sample(n, `(${this.source(first)}).wxxx`);
      case Op.texreg2gb: return this.sample(n, `(${this.source(first)}).yzzz`);
      case Op.texreg2rgb: return this.sample(n, this.source(first));
      case Op.texm3x2pad: this.emit(`${this.temp('m')}.x = ${row(n)};`); return '';
      case Op.texm3x2tex: this.emit(`${this.temp('m')}.y = ${row(n)};`); return this.sample(n, 'm');
      case Op.texm3x3pad: this.emit(`${this.temp('m')}.${this.pads++ % 2 ? 'y' : 'x'} = ${row(n)};`); return '';
      case Op.texm3x3: case Op.texm3x3tex: case Op.texm3x3spec: case Op.texm3x3vspec: {
        this.emit(`${this.temp('m')}.z = ${row(n)};`);
        if (i.op === Op.texm3x3) return 'vec4(m.xyz, 1.0)';
        if (i.op === Op.texm3x3tex) return this.sample(n, 'm');
        const eye = i.op === Op.texm3x3spec ? `(${this.source(i.sources[1])}).xyz`
          : `vec3(${this.coordinate(n - 2)}.w, ${this.coordinate(n - 1)}.w, ${this.coordinate(n)}.w)`;
        return this.sample(n, `vec4(2.0 * dot(m.xyz, ${eye}) / dot(m.xyz, m.xyz) * m.xyz - ${eye}, 0.0)`);
      }
      case Op.texdp3: return `vec4(${row(n)})`;
      case Op.texdp3tex: return this.sample(n, `vec4(${row(n)}, 0.0, 0.0, 0.0)`);
      case Op.bem: {
        this.result.usesBump = true;
        const [a, b] = i.sources.map(s => `(${this.source(s)})`);
        return `(${a} + vec4(dot(${b}.xy, bump[${n}].xz), dot(${b}.xy, bump[${n}].yw), 0.0, 0.0))`;
      }
    }
    return null;
  }
  private pads = 0;

  /** Control flow; false for other instructions */
  private flow({ op, control, sources }: Instruction): boolean {
    const open = (line: string): void => { this.emit(line); this.depth++; };
    const close = (line: string): void => { this.depth--; this.emit(line); };
    const compare = (): string => `(${this.source(sources[0])}).x ${COMPARISONS[control & 7]} (${this.source(sources[1])}).x`;
    switch (op) {
      case Op.nop: return true;
      case Op.if: open(`if (${this.bool(sources[0])}) {`); return true;
      case Op.ifc: open(`if (${compare()}) {`); return true;
      case Op.else: close('} else {'); this.depth++; return true;
      case Op.endif: close('}'); return true;
      case Op.rep: open(`for (int n${this.depth} = 0; n${this.depth} < ${this.int(sources[0])}.x; n${this.depth}++) {`); return true;
      case Op.loop: {
        const n = `n${this.depth}`, range = this.int(sources[1]);
        open(`for (int ${n} = 0; ${n} < ${range}.x; ${n}++) {`);
        this.emit(`aL = ${range}.y + ${n} * ${range}.z;`);
        return true;
      }
      case Op.endrep: case Op.endloop: close('}'); return true;
      case Op.break: this.emit('break;'); return true;
      case Op.breakc: this.emit(`if (${compare()}) break;`); return true;
      case Op.breakp: this.emit(`if (${this.bool(sources[0])}) break;`); return true;
      case Op.call: this.emit(`l${sources[0].index}();`); return true;
      case Op.callnz: this.emit(`if (${this.bool(sources[1])}) l${sources[0].index}();`); return true;
      case Op.ret: if (this.lines !== this.body) { this.functions.push('}'); this.lines = this.body; } return true;
      case Op.label: this.functions.push(`void l${sources[0].index}() {`); this.lines = this.functions; return true;
    }
    return false;
  }
}

export function translateShader(shader: ParsedShader, options: TranslateOptions = {}): TranslatedShader {
  return new Translator(shader, options).run();
}
