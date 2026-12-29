import { Op, type Instruction, type ParsedShader, type Source } from './shader-parse';

const MATRICES: Record<number, [columns: number, rows: number]> = {
  [Op.m4x4]: [4, 4], [Op.m4x3]: [4, 3], [Op.m3x4]: [3, 4], [Op.m3x3]: [3, 3], [Op.m3x2]: [3, 2],
};

/** Functions that behave as Direct3D says where GLSL leaves the result open */
export const ALU_FUNCTIONS = `
vec4 d_rcp(float x) { return vec4(x == 0.0 ? 3.4e38 : 1.0 / x); }
vec4 d_rsq(float x) { return vec4(x == 0.0 ? 3.4e38 : inversesqrt(abs(x))); }
vec4 d_log(float x) { return vec4(x == 0.0 ? -3.4e38 : log2(abs(x))); }
vec4 d_nrm(vec4 v) { float d = dot(v.xyz, v.xyz); return d == 0.0 ? vec4(0.0) : v * inversesqrt(d); }
vec4 d_pow(float x, float y) { return vec4(y == 0.0 ? 1.0 : x == 0.0 ? 0.0 : pow(abs(x), y)); }
vec4 d_lit(vec4 v) {
  float p = clamp(v.w, -127.9961, 127.9961);
  return vec4(1.0, max(v.x, 0.0), v.x > 0.0 && v.y > 0.0 ? pow(v.y, p) : 0.0, 1.0);
}`;

/** Value of an arithmetic instruction as a vec4 expression; null for one that is not known */
export function aluExpression(
  { op, sources }: Instruction, [a, b, c]: string[], shader: ParsedShader, rowOf: (source: Source, row: number) => string,
): string | null {
  const matrix = MATRICES[op];
  if (matrix) {
    const [columns, rows] = matrix, axes = columns === 4 ? 'xyzw' : 'xyz';
    const values = [0, 1, 2, 3].map(row => (row < rows ? `dot((${a}).${axes}, (${rowOf(sources[1], row)}).${axes})` : '0.0'));
    return `vec4(${values.join(', ')})`;
  }
  switch (op) {
    case Op.mov: case Op.mova: return a;
    case Op.add: return `(${a} + ${b})`;
    case Op.sub: return `(${a} - ${b})`;
    case Op.mul: return `(${a} * ${b})`;
    case Op.mad: return `(${a} * ${b} + ${c})`;
    case Op.rcp: return `d_rcp((${a}).x)`;
    case Op.rsq: return `d_rsq((${a}).x)`;
    case Op.dp3: return `vec4(dot((${a}).xyz, (${b}).xyz))`;
    case Op.dp4: return `vec4(dot(${a}, ${b}))`;
    case Op.dp2add: return `vec4(dot((${a}).xy, (${b}).xy) + (${c}).x)`;
    case Op.min: return `min(${a}, ${b})`;
    case Op.max: return `max(${a}, ${b})`;
    case Op.slt: return `vec4(lessThan(${a}, ${b}))`;
    case Op.sge: return `vec4(greaterThanEqual(${a}, ${b}))`;
    case Op.exp: return `vec4(exp2((${a}).x))`;
    case Op.log: case Op.logp: return `d_log((${a}).x)`;
    case Op.expp: return shader.major < 2 ? `vec4(exp2(floor((${a}).x)), fract((${a}).x), exp2((${a}).x), 1.0)` : `vec4(exp2((${a}).x))`;
    case Op.lit: return `d_lit(${a})`;
    case Op.dst: return `vec4(1.0, (${a}).y * (${b}).y, (${a}).z, (${b}).w)`;
    case Op.lrp: return `mix(${c}, ${b}, ${a})`;
    case Op.frc: return `fract(${a})`;
    case Op.pow: return `d_pow((${a}).x, (${b}).x)`;
    case Op.crs: return `vec4(cross((${a}).xyz, (${b}).xyz), 0.0)`;
    case Op.sgn: return `sign(${a})`;
    case Op.abs: return `abs(${a})`;
    case Op.nrm: return `d_nrm(${a})`;
    case Op.sincos: return `vec4(cos((${a}).x), sin((${a}).x), 0.0, 0.0)`;
    case Op.cmp: return `mix(${c}, ${b}, greaterThanEqual(${a}, vec4(0.0)))`;
    case Op.cnd: return `mix(${c}, ${b}, greaterThan(${a}, vec4(0.5)))`;
    case Op.dsx: return `dFdx(${a})`;
    // The picture is stored with its first line first, as Direct3D has it
    case Op.dsy: return `dFdy(${a})`;
  }
  return null;
}
