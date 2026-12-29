// Reader for the shader bytecode of Direct3D 9 (d3d9types.h: D3DSIO_*, D3DSPR_*, D3DSP_*)

export const Op = {
  nop: 0, mov: 1, add: 2, sub: 3, mad: 4, mul: 5, rcp: 6, rsq: 7, dp3: 8, dp4: 9, min: 10, max: 11, slt: 12, sge: 13, exp: 14, log: 15,
  lit: 16, dst: 17, lrp: 18, frc: 19, m4x4: 20, m4x3: 21, m3x4: 22, m3x3: 23, m3x2: 24, call: 25, callnz: 26, loop: 27, ret: 28,
  endloop: 29, label: 30, dcl: 31, pow: 32, crs: 33, sgn: 34, abs: 35, nrm: 36, sincos: 37, rep: 38, endrep: 39, if: 40, ifc: 41,
  else: 42, endif: 43, break: 44, breakc: 45, mova: 46, defb: 47, defi: 48, texcoord: 64, texkill: 65, tex: 66, texbem: 67, texbeml: 68,
  texreg2ar: 69, texreg2gb: 70, texm3x2pad: 71, texm3x2tex: 72, texm3x3pad: 73, texm3x3tex: 74, texm3x3spec: 76, texm3x3vspec: 77,
  expp: 78, logp: 79, cnd: 80, def: 81, texreg2rgb: 82, texdp3tex: 83, texm3x2depth: 84, texdp3: 85, texm3x3: 86, texdepth: 87,
  cmp: 88, bem: 89, dp2add: 90, dsx: 91, dsy: 92, texldd: 93, setp: 94, texldl: 95, breakp: 96,
} as const;

const PHASE = 0xFFFD, COMMENT = 0xFFFE, END = 0xFFFF;

export const Reg = {
  temp: 0, input: 1, constant: 2, address: 3, rasterizer: 4, colorOut: 5, texcoordOut: 6, constInt: 7, target: 8, depthOut: 9,
  sampler: 10, constBool: 14, loop: 15, misc: 17, label: 18, predicate: 19,
} as const;

export interface Relative { type: number; index: number; component: number }
export interface Source { type: number; index: number; swizzle: number; modifier: number; relative?: Relative }
export interface Dest { type: number; index: number; mask: number; saturate: boolean; shift: number }
export interface Instruction {
  op: number;
  /** Bits 16 to 23 of the instruction: comparison, or kind of texture access */
  control: number;
  dest?: Dest;
  sources: Source[];
  predicate?: Source;
}
export interface Declaration { usage: number; usageIndex: number; samplerType: number; reg: Dest }

export interface ParsedShader {
  isPixel: boolean;
  major: number;
  minor: number;
  instructions: Instruction[];
  declarations: Declaration[];
  floats: Map<number, Float32Array>;
  ints: Map<number, Int32Array>;
  bools: Map<number, boolean>;
  /** Length in tokens, with the end token */
  length: number;
}

/** Operands of the instructions of shader model 1, whose tokens do not tell their length */
const OPERANDS: Record<number, number> = {
  [Op.nop]: 0, [Op.mov]: 2, [Op.rcp]: 2, [Op.rsq]: 2, [Op.exp]: 2, [Op.log]: 2, [Op.lit]: 2, [Op.frc]: 2, [Op.expp]: 2, [Op.logp]: 2,
  [Op.mad]: 4, [Op.lrp]: 4, [Op.cnd]: 4, [Op.cmp]: 4, [Op.def]: 5, [Op.texkill]: 1, [Op.texbem]: 2, [Op.texbeml]: 2,
  [Op.texreg2ar]: 2, [Op.texreg2gb]: 2, [Op.texreg2rgb]: 2, [Op.texm3x2pad]: 2, [Op.texm3x2tex]: 2, [Op.texm3x3pad]: 2, [Op.texm3x3tex]: 2,
  [Op.texm3x3spec]: 3, [Op.texm3x3vspec]: 2, [Op.texdp3tex]: 2, [Op.texm3x2depth]: 2, [Op.texdp3]: 2, [Op.texm3x3]: 2, [Op.texdepth]: 1,
  [Op.dcl]: 2, [Op.ret]: 0,
};
const BINARY_OPERANDS = 3;

/** Instructions whose first operand is read, not written */
const NO_DEST = new Set<number>([Op.nop, Op.call, Op.callnz, Op.loop, Op.ret, Op.endloop, Op.label, Op.rep, Op.endrep, Op.if, Op.ifc, Op.else, Op.endif, Op.break, Op.breakc, Op.breakp]);

const registerType = (token: number): number => ((token >>> 28) & 7) | ((token >>> 8) & 0x18);
const RELATIVE = 0x2000, PREDICATED = 0x10000000;

/** The constants beyond 2047 have register types of their own */
const CONSTANT_BANKS: Record<number, number> = { 11: 2048, 12: 4096, 13: 6144 };

function readDest(token: number): Dest {
  const shift = (token >>> 24) & 0xF;
  return {
    type: registerType(token), index: token & 0x7FF, mask: (token >>> 16) & 0xF,
    saturate: (token & 0x100000) !== 0, shift: shift & 8 ? shift - 16 : shift,
  };
}

/** Read a shader from a function that gives its tokens by position */
export function parseShader(token: (index: number) => number): ParsedShader {
  const version = token(0) >>> 0;
  const isPixel = version >>> 16 === 0xFFFF, major = (version >>> 8) & 0xFF, minor = version & 0xFF;
  const shader: ParsedShader = {
    isPixel, major, minor, instructions: [], declarations: [], floats: new Map(), ints: new Map(), bools: new Map(), length: 0,
  };
  const asFloat = new DataView(new ArrayBuffer(4));
  const float = (value: number): number => { asFloat.setUint32(0, value); return asFloat.getFloat32(0); };

  let at = 1;
  for (;;) {
    const head = token(at++) >>> 0, op = head & 0xFFFF;
    if (op === END) break;
    if (op === COMMENT) { at += (head >>> 16) & 0x7FFF; continue; }
    if (op === PHASE) continue;
    const textureOperands = op === Op.tex || op === Op.texcoord ? (minor >= 4 ? 2 : 1) : 0;
    const length = major >= 2 ? (head >>> 24) & 0xF : textureOperands || (OPERANDS[op] ?? BINARY_OPERANDS);
    const start = at, end = at + length;
    at = end;

    if (op === Op.def) { shader.floats.set(token(start) & 0x7FF, Float32Array.from([1, 2, 3, 4], i => float(token(start + i)))); continue; }
    if (op === Op.defi) { shader.ints.set(token(start) & 0x7FF, Int32Array.from([1, 2, 3, 4], i => token(start + i) | 0)); continue; }
    if (op === Op.defb) { shader.bools.set(token(start) & 0x7FF, token(start + 1) !== 0); continue; }
    if (op === Op.dcl) {
      const kind = token(start);
      shader.declarations.push({ usage: kind & 0x1F, usageIndex: (kind >>> 16) & 0xF, samplerType: (kind >>> 27) & 0xF, reg: readDest(token(start + 1)) });
      continue;
    }

    let next = start;
    const readSource = (): Source => {
      const t = token(next++) >>> 0, type = registerType(t);
      const source: Source = {
        type: type in CONSTANT_BANKS ? Reg.constant : type, index: (t & 0x7FF) + (CONSTANT_BANKS[type] ?? 0),
        swizzle: (t >>> 16) & 0xFF, modifier: (t >>> 24) & 0xF,
      };
      if (t & RELATIVE) {
        if (major >= 2) {
          const r = token(next++) >>> 0;
          source.relative = { type: registerType(r), index: r & 0x7FF, component: (r >>> 16) & 3 };
        } else source.relative = { type: Reg.address, index: 0, component: 0 };
      }
      return source;
    };
    const instruction: Instruction = { op, control: (head >>> 16) & 0xFF, sources: [] };
    if (!NO_DEST.has(op) && next < end) {
      const t = token(next++) >>> 0;
      instruction.dest = readDest(t);
      if (t & RELATIVE && major >= 3) next++; // outputs by index are not used by compilers
    }
    if (major >= 2 && head & PREDICATED) instruction.predicate = readSource();
    while (next < end) instruction.sources.push(readSource());
    shader.instructions.push(instruction);
  }
  shader.length = at;
  return shader;
}
