import type { Emulator } from '../../emulator';
import { dcOffset } from './dc-state';
import { deviceToLogical, logicalToDevice } from './map-mode';
import { withScratch } from './metafile/format';
import type { DCInfo } from './types';
import { SIZEOF_POINT, SIZEOF_RECT } from '../types';

// The canvas of a DC is moved to the origins of its mapping mode, but never scaled: lines stay one
// pixel wide and text is drawn with a font of the right size. Instead the coordinates of a drawing
// function are converted before it runs. While it does, `dc.inPixels` is set.

interface Point { x: number; y: number }

/** Pixels for each logical unit; negative when an axis runs the other way */
export const scaleOf = (dc: DCInfo): Point => ({
  x: (dc.viewportExtX ?? 1) / (dc.windowExtX ?? 1), y: (dc.viewportExtY ?? 1) / (dc.windowExtY ?? 1),
});

/** Whether coordinates given for this DC still have to be converted */
export function needsScaling(dc: DCInfo): boolean {
  if (dc.inPixels) return false;
  const { x, y } = scaleOf(dc);
  return x !== 1 || y !== 1;
}

/** Position on the moved canvas */
export function toDrawing(dc: DCInfo, x: number, y: number): Point {
  if (!needsScaling(dc)) return { x, y };
  const at = logicalToDevice(dc, x, y), origin = dcOffset(dc);
  return { x: at.x - origin.x, y: at.y - origin.y };
}
const toLogical = (dc: DCInfo, x: number, y: number): Point => {
  const origin = dcOffset(dc);
  return deviceToLogical(dc, x + origin.x, y + origin.y);
};

/** A width or height in pixels: at least one, unless it is 0 */
const pixels = (size: number, scale: number): number => size && Math.max(1, Math.round(Math.abs(size * scale)));
export function sizeInPixels(dc: DCInfo, width: number, height: number): Point {
  if (!needsScaling(dc)) return { x: width, y: height };
  const scale = scaleOf(dc);
  return { x: pixels(width, scale.x), y: pixels(height, scale.y) };
}

/** Runs a drawing function that is given pixels; the current position is converted on the way in and out */
export function inPixels<T>(dc: DCInfo, run: () => T): T {
  if (!needsScaling(dc)) return run();
  const { penPosX, penPosY } = dc, start = toDrawing(dc, penPosX, penPosY);
  dc.penPosX = start.x;
  dc.penPosY = start.y;
  dc.inPixels = true;
  try { return run(); } finally {
    dc.inPixels = false;
    const moved = dc.penPosX !== start.x || dc.penPosY !== start.y;
    const end = moved ? toLogical(dc, dc.penPosX, dc.penPosY) : { x: penPosX, y: penPosY };
    dc.penPosX = end.x;
    dc.penPosY = end.y;
  }
}

/** An area as signed sizes, which are negative where an axis runs the other way */
function signedArea(dc: DCInfo, x: number, y: number, width: number, height: number): number[] {
  const from = toDrawing(dc, x, y), to = toDrawing(dc, x + width, y + height);
  return [from.x, from.y, to.x - from.x, to.y - from.y];
}
/** The same area with positive sizes; an area that runs left or up contains the pixel it starts at */
function plainArea([x, y, width, height]: number[]): number[] {
  return [width < 0 ? x + width + 1 : x, height < 0 ? y + height + 1 : y, Math.abs(width), Math.abs(height)];
}
function box(dc: DCInfo, [left, top, right, bottom]: number[]): number[] {
  const a = toDrawing(dc, left, top), b = toDrawing(dc, right, bottom);
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}

const readInts = (emu: Emulator, at: number, count: number): number[] => Array.from({ length: count }, (_, i) => emu.memory.readI32(at + i * 4));
const writeInts = (emu: Emulator, at: number, values: number[]): void => values.forEach((value, i) => emu.memory.writeU32(at + i * 4, value >>> 0));

/**
 * A handler whose coordinates are converted first. `kinds` has a letter for each argument:
 * `xy` position, `ltrb` box, `awwh` area with positive sizes, `swwh` area with signed sizes, `wh` size;
 * `R` address of a RECT, `B` of one that is changed, `F` of one that is filled;
 * `P` address of POINTs, their number follows, `D` the same with an address in between,
 * `C` address of POINTs in several groups, the sizes and number of these follow.
 * With `endsThere` the last point becomes the current position.
 */
export function scaled(emu: Emulator, kinds: string, handler: (emu: Emulator) => number | undefined, endsThere = false): () => number | undefined {
  return () => {
    const dc = emu.getDC(emu.readArg(0));
    if (!dc || !needsScaling(dc)) return handler(emu);
    const args = Array.from(kinds, (_, i) => emu.readArg(i) | 0), out = [...args];
    const put = (i: number, values: number[]) => out.splice(i, values.length, ...values);
    let pointer = -1, values: number[] = [], last: number[] | null = null;
    for (let i = 0; i < kinds.length; i++) {
      const four = args.slice(i, i + 4), [x, y] = four;
      switch (kinds[i]) {
        case 'x': {
          const at = toDrawing(dc, x, y);
          put(i, [at.x, at.y]);
          last = [x, y];
          break;
        }
        case 'l': put(i, box(dc, four)); break;
        case 'a': case 's': {
          const area = signedArea(dc, four[0], four[1], four[2], four[3]);
          put(i, kinds[i] === 's' ? area : plainArea(area));
          i += 3;
          break;
        }
        case 'w': out[i] = pixels(x, scaleOf(dc).x); break;
        case 'h': out[i] = pixels(x, scaleOf(dc).y); break;
        case 'R': case 'B': case 'F': {
          if (!x) break;
          pointer = i;
          const [left, top, right, bottom] = readInts(emu, x, SIZEOF_RECT / 4);
          if (kinds[i] !== 'F') { values = box(dc, [left, top, right, bottom]); break; }
          const [l, t, width, height] = plainArea(signedArea(dc, left, top, right - left, bottom - top));
          values = [l, t, l + width, t + height];
          break;
        }
        case 'P': case 'D': case 'C': {
          const count = kinds[i] === 'P' ? y : kinds[i] === 'D' ? args[i + 2] : readInts(emu, y, args[i + 2]).reduce((sum, size) => sum + size, 0);
          const points = readInts(emu, x, Math.max(0, count) * 2);
          pointer = i;
          last = points.slice(-2);
          values = points.flatMap((value, j) => {
            if (j & 1) return [];
            const at = toDrawing(dc, value, points[j + 1]);
            return [at.x, at.y];
          });
          break;
        }
      }
    }
    const run = () => inPixels(dc, () => emu.withArgs(out, () => handler(emu)));
    const result = pointer < 0 ? run() : withScratch(emu, Math.max(values.length * 4, SIZEOF_POINT), at => {
      writeInts(emu, at, values);
      out[pointer] = at;
      const answer = run();
      if (kinds[pointer] === 'B') {
        const [left, top, right, bottom] = readInts(emu, at, SIZEOF_RECT / 4);
        const flip = scaleOf(dc), a = toLogical(dc, left, top), b = toLogical(dc, right, bottom);
        writeInts(emu, args[pointer], [flip.x < 0 ? b.x : a.x, flip.y < 0 ? b.y : a.y, flip.x < 0 ? a.x : b.x, flip.y < 0 ? a.y : b.y]);
      }
      return answer;
    });
    if (endsThere && result && last?.length === 2) [dc.penPosX, dc.penPosY] = last;
    return result;
  };
}

const COORDINATES: Record<string, string> = {
  Rectangle: '.ltrb', Ellipse: '.ltrb', RoundRect: '.ltrbwh', Arc: '.ltrbxyxy', Pie: '.ltrbxyxy', Chord: '.ltrbxyxy', ArcTo: '.ltrbxyxy', AngleArc: '.xyw..',
  SetPixel: '.xy.', SetPixelV: '.xy.', GetPixel: '.xy', FloodFill: '.xy.', ExtFloodFill: '.xy..',
  Polyline: '.P.', Polygon: '.P.', PolyBezier: '.P.', PolyPolygon: '.C..', PolyPolyline: '.C..',
  TextOutA: '.xy..', TextOutW: '.xy..', ExtTextOutA: '.xy.R...', ExtTextOutW: '.xy.R...',
  PatBlt: '.awwh.', SetDIBitsToDevice: '.xy.........', StretchDIBits: '.swwh........',
};
const TO_LAST_POINT: Record<string, string> = { LineTo: '.xy', PolylineTo: '.P.', PolyBezierTo: '.P.', PolyDraw: '.D..' };

/** TEXTMETRIC begins with these numbers: heights and widths, then the weight and the overhang */
const TM_HEIGHTS = 5, TM_WIDTHS = [5, 6, 8];
const OTM_TEXTMETRIC = 4, OTM_HEIGHTS_A = [96, 100, 104, 108, 112, 120, 128], OTM_WIDTHS_A = [116, 124];
const SIZEOF_ABC = 12;

/** Makes the functions of GDI32 follow the scale of the mapping mode */
export function registerScaling(emu: Emulator): void {
  const { memory } = emu, number = new DataView(new ArrayBuffer(4)), gdi = (name: string) => emu.apiDefs.get(`GDI32.DLL:${name}`)!;
  for (const [table, endsThere] of [[COORDINATES, false], [TO_LAST_POINT, true]] as const) {
    for (const [name, kinds] of Object.entries(table)) {
      const def = gdi(name);
      def.handler = scaled(emu, kinds, def.handler, endsThere);
    }
  }

  // Copying between two DCs, each with a scale of its own: (dc, x, y, width, height, source, x, y, [width, height,] operation)
  const bitBlt = gdi('BitBlt'), stretchBlt = gdi('StretchBlt'), { handler: copy } = bitBlt, { handler: stretch } = stretchBlt;
  const blit = (stretches: boolean) => () => {
    const to = emu.getDC(emu.readArg(0)), from = emu.getDC(emu.readArg(5)), own = stretches ? stretch : copy;
    if (!to || !(needsScaling(to) || (from && needsScaling(from)))) return own(emu);
    const args = Array.from({ length: stretches ? 11 : 9 }, (_, i) => emu.readArg(i) | 0), operation = args[args.length - 1];
    const target = signedArea(to, args[1], args[2], args[3], args[4]);
    const [width, height] = stretches ? [args[8], args[9]] : [args[3], args[4]];
    const source = from ? signedArea(from, args[6], args[7], width, height) : target;
    const same = target[2] === source[2] && target[3] === source[3];
    const call = () => (same
      ? emu.withArgs([args[0], ...plainArea(target), args[5], ...plainArea(source).slice(0, 2), operation], () => copy(emu))
      : emu.withArgs([args[0], ...target, args[5], ...source, operation], () => stretch(emu)));
    return inPixels(to, () => (from ? inPixels(from, call) : call()));
  };
  bitBlt.handler = blit(false);
  stretchBlt.handler = blit(true);

  // Measuring: the font has its size in pixels, the answers are in logical units
  const measured = (name: string, convert: (units: (value: number, axis: 'x' | 'y') => number, arg: (i: number) => number) => void, given?: (args: number[], dc: DCInfo) => void) => {
    const def = gdi(name), { handler } = def;
    def.handler = () => {
      const dc = emu.getDC(emu.readArg(0));
      if (!dc || !needsScaling(dc)) return handler(emu);
      const args = Array.from({ length: def.stackBytes / 4 }, (_, i) => emu.readArg(i)), passed = [...args], scale = scaleOf(dc);
      given?.(passed, dc);
      const result = inPixels(dc, () => emu.withArgs(passed, () => handler(emu)));
      if (result) convert((value, axis) => value / Math.abs(scale[axis]), i => args[i]);
      return result;
    };
  };
  const change = (at: number, how: (value: number) => number) => memory.writeU32(at, Math.round(how(memory.readI32(at))) >>> 0);
  for (const suffix of ['A', 'W']) {
    const size = (at: number, units: (value: number, axis: 'x' | 'y') => number) => {
      if (!at) return;
      change(at, value => units(value, 'x'));
      change(at + 4, value => units(value, 'y'));
    };
    for (const name of ['GetTextExtentPoint32', 'GetTextExtentPoint']) measured(name + suffix, (units, arg) => size(arg(3), units));
    // (hdc, text, count, longest, number that fit, ends, size)
    measured(`GetTextExtentExPoint${suffix}`, (units, arg) => {
      for (let i = 0; arg(5) && i < arg(2); i++) change(arg(5) + i * 4, value => units(value, 'x'));
      size(arg(6), units);
    }, (args, dc) => { args[3] = pixels(args[3] | 0, scaleOf(dc).x); });

    const metrics = (at: number, units: (value: number, axis: 'x' | 'y') => number) => {
      for (let i = 1; i < TM_HEIGHTS; i++) change(at + i * 4, value => units(value, 'y'));
      for (const i of TM_WIDTHS) change(at + i * 4, value => units(value, 'x'));
      memory.writeU32(at, memory.readU32(at + 4) + memory.readU32(at + 8)); // the height is ascent and descent
    };
    measured(`GetTextMetrics${suffix}`, (units, arg) => metrics(arg(1), units));
    measured(`GetOutlineTextMetrics${suffix}`, (units, arg) => {
      const fits = (at: number) => at + 4 <= arg(1);
      if (!arg(2) || !fits(OTM_WIDTHS_A[0])) return;
      metrics(arg(2) + OTM_TEXTMETRIC, units);
      if (suffix === 'W') return; // nothing else is filled in
      for (const at of OTM_HEIGHTS_A.filter(fits)) change(arg(2) + at, value => units(value, 'y'));
      for (const at of OTM_WIDTHS_A.filter(fits)) change(arg(2) + at, value => units(value, 'x'));
    });

    // (hdc, first, last, buffer)
    const widths = (name: string, bytes: number, float = false) => measured(name + suffix, (units, arg) => {
      for (let at = arg(3), end = at + (arg(2) - arg(1) + 1) * bytes; at < end; at += 4) {
        if (float) {
          number.setUint32(0, memory.readU32(at));
          number.setFloat32(0, units(number.getFloat32(0), 'x'));
          memory.writeU32(at, number.getUint32(0));
        } else change(at, value => units(value, 'x'));
      }
    });
    widths('GetCharWidth', 4);
    widths('GetCharWidth32', 4);
    widths('GetCharABCWidths', SIZEOF_ABC);
    widths('GetCharABCWidthsFloat', SIZEOF_ABC, true);
  }
}
