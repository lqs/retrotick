/** Spheres, cylinders and disks of GLU32.DLL */
import * as GL from './constants';
import type { GLContext } from './context';
import type { Registrar } from './registrar';

const GLU_POINT = 100010, GLU_LINE = 100011, GLU_FILL = 100012, GLU_SILHOUETTE = 100013;
const GLU_SMOOTH = 100000, GLU_NONE = 100002, GLU_INSIDE = 100021, GLU_OUTSIDE = 100020;

interface Quadric { normals: number; texture: boolean; inside: boolean; style: number }
interface Point { place: number[]; normal: number[]; texCoord: number[] }

/** A surface of slices (around the axis) and stacks. `at` gives a point for the parts of the way around and along */
function draw(c: GLContext, { normals, texture, inside, style }: Quadric, slices: number, stacks: number, at: (around: number, along: number) => Point): void {
  const { assembler, state: { attributes: { current } } } = c, { normal, texCoord } = current, side = inside ? -1 : 1;
  const point = (i: number, j: number, flatNormal?: number[]): void => {
    const { place: [x, y, z], normal: n, texCoord: t } = at(i / slices, j / stacks);
    if (normals !== GLU_NONE) current.normal = (flatNormal ?? n).map(v => v * side);
    if (texture) current.texCoord = [[t[0], t[1], 0, 1], ...texCoord.slice(1)];
    assembler.vertex(x, y, z, 1);
  };
  const run = (mode: number, count: number, each: (i: number) => void): void => {
    assembler.begin(mode);
    for (let i = 0; i < count; i++) each(i);
    assembler.end();
  };
  if (style === GLU_POINT) for (let j = 0; j <= stacks; j++) run(GL.POINTS, slices, i => point(i, j));
  else if (style === GLU_LINE || style === GLU_SILHOUETTE) {
    for (let j = 0; j <= stacks; j++) if (style === GLU_LINE || j === 0 || j === stacks) run(GL.LINE_STRIP, slices + 1, i => point(i, j));
    for (let i = 0; i < slices; i++) run(GL.LINE_STRIP, stacks + 1, j => point(i, j));
  } else {
    for (let j = 0; j < stacks; j++) {
      run(GL.QUADS, slices, i => {
        // With GLU_FLAT every face has one normal
        const flat = normals === GLU_SMOOTH ? undefined : at((i + 0.5) / slices, (j + 0.5) / stacks).normal;
        const corners = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
        // Slices go clockwise, seen from the end of the axis
        for (const [a, b] of inside ? corners : corners.reverse()) point(a, b, flat);
      });
    }
  }
  Object.assign(current, { normal, texCoord });
}

export function registerQuadrics(glu: Registrar): void {
  const quadrics = new Map<number, Quadric>();
  glu.plain('gluNewQuadric', '', () => {
    const address = glu.emu.allocHeap(16);
    quadrics.set(address, { normals: GLU_SMOOTH, texture: false, inside: false, style: GLU_FILL });
    return address;
  });
  glu.plain('gluDeleteQuadric', 'u', address => { quadrics.delete(address); return 0; });
  const change = (name: string, apply: (quadric: Quadric, value: number) => void): void => glu.plain(name, 'uu', (address, value) => {
    const quadric = quadrics.get(address);
    if (quadric) apply(quadric, value);
    return 0;
  });
  change('gluQuadricNormals', (quadric, value) => { quadric.normals = value; });
  change('gluQuadricTexture', (quadric, value) => { quadric.texture = (value & 0xFF) !== 0; });
  change('gluQuadricOrientation', (quadric, value) => { if (value === GLU_INSIDE || value === GLU_OUTSIDE) quadric.inside = value === GLU_INSIDE; });
  change('gluQuadricDrawStyle', (quadric, value) => { quadric.style = value; });
  // The only callback is for errors, and there are none to report
  glu.plain('gluQuadricCallback', 'uuu', () => 0);

  const shape = (name: string, signature: string, make: (c: GLContext, quadric: Quadric, args: number[]) => void): void => glu.command(name, `u${signature}`,
    (c: GLContext, quadric: Quadric | null, args: number[]) => { if (quadric) make(c, quadric, args); },
    { prepare: (_, [address, ...args]) => { const quadric = quadrics.get(address); return [quadric ? { ...quadric } : null, args]; } });
  const circle = (part: number): [sin: number, cos: number] => { const angle = part * 2 * Math.PI; return part === 1 ? [0, 1] : [Math.sin(angle), Math.cos(angle)]; };

  shape('gluSphere', 'dii', (c, quadric, [radius, slices, stacks]) => {
    if (radius < 0 || slices < 2 || stacks < 2) return;
    draw(c, quadric, slices, stacks, (around, along) => {
      const [sin, cos] = circle(around), angle = (along - 0.5) * Math.PI, out = along === 0 || along === 1 ? 0 : Math.cos(angle), normal = [sin * out, cos * out, Math.sin(angle)];
      return { place: normal.map(v => v * radius), normal, texCoord: [around, along] };
    });
  });
  shape('gluCylinder', 'dddii', (c, quadric, [base, top, height, slices, stacks]) => {
    if (base < 0 || top < 0 || height < 0 || slices < 2 || stacks < 1) return;
    const slope = Math.hypot(height, base - top) || 1;
    draw(c, quadric, slices, stacks, (around, along) => {
      const [sin, cos] = circle(around), radius = base + (top - base) * along;
      return { place: [sin * radius, cos * radius, height * along], normal: [sin * height / slope, cos * height / slope, (base - top) / slope], texCoord: [around, along] };
    });
  });
  const disk = (c: GLContext, quadric: Quadric, inner: number, outer: number, slices: number, loops: number, start: number, sweep: number): void => {
    if (inner < 0 || outer <= 0 || inner > outer || slices < 2 || loops < 1) return;
    draw(c, quadric, slices, loops, (around, along) => {
      const [sin, cos] = circle(Math.abs(sweep) >= 360 ? around : (start + around * sweep) / 360), radius = outer + (inner - outer) * along;
      return { place: [sin * radius, cos * radius, 0], normal: [0, 0, 1], texCoord: [sin * radius / outer / 2 + 0.5, cos * radius / outer / 2 + 0.5] };
    });
  };
  shape('gluDisk', 'ddii', (c, quadric, [inner, outer, slices, loops]) => disk(c, quadric, inner, outer, slices, loops, 0, 360));
  shape('gluPartialDisk', 'ddiidd', (c, quadric, [inner, outer, slices, loops, start, sweep]) => disk(c, quadric, inner, outer, slices, loops, start, sweep));
}
