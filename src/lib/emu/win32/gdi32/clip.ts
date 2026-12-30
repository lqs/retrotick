import type { Emulator } from '../../emulator';
import { shownBoxes } from '../../window-surface';
import {
  COMPLEXREGION, ERROR_REGION, NULLREGION, RGN_AND, RGN_COPY, RGN_DIFF, RGN_OR, RGN_XOR, SIMPLEREGION,
} from '../types';
import { setClip } from './dc-state';
import { deviceToLogical, logicalToDevice, surfaceSize } from './map-mode';
import {
  bounds, boxShape, combine, contains, EVERYWHERE, inBoth, inEither, inFirstOnly, inOne, move, touches, type Shape,
} from './region-shape';
import type { DCInfo, RegionInfo } from './types';

export const kindOf = (shape: Shape): number => (shape.length > 1 ? COMPLEXREGION : shape.length ? SIMPLEREGION : NULLREGION);

/** The CombineRgn operations; null for an unknown one */
export function combineBy(mode: number, a: Shape, b: Shape): Shape | null {
  if (mode === RGN_COPY) return a;
  const keep = { [RGN_AND]: inBoth, [RGN_OR]: inEither, [RGN_XOR]: inOne, [RGN_DIFF]: inFirstOnly }[mode];
  return keep ? combine(a, b, keep) : null;
}

/** The part of a DC that drawing can reach, in device coordinates */
export function reachable(emu: Emulator, dc: DCInfo): Shape {
  const { cw, ch } = surfaceSize(emu, dc);
  const shown = combine(shownBoxes(dc) ?? EVERYWHERE, boxShape(0, 0, cw, ch), inBoth);
  return dc.clip ? combine(shown, dc.clip, inBoth) : shown;
}

export function registerClip(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');
  const theDC = () => emu.getDC(emu.readArg(0));
  const region = (arg: number) => emu.handles.get<RegionInfo>(emu.readArg(arg));
  const deviceBox = (dc: DCInfo, [x0, y0, x1, y1]: number[]): Shape => {
    const a = logicalToDevice(dc, x0, y0), b = logicalToDevice(dc, x1, y1);
    return boxShape(a.x, a.y, b.x, b.y);
  };
  const change = (dc: DCInfo, shape: Shape | null): number => {
    setClip(dc, shape);
    return kindOf(reachable(emu, dc));
  };

  const clipRect = (mode: number) => () => {
    const dc = theDC();
    return dc ? change(dc, combineBy(mode, dc.clip ?? EVERYWHERE, deviceBox(dc, [1, 2, 3, 4].map(i => emu.readArg(i) | 0)))) : ERROR_REGION;
  };
  gdi32.register('IntersectClipRect', 5, clipRect(RGN_AND));
  gdi32.register('ExcludeClipRect', 5, clipRect(RGN_DIFF));

  const select = (mode: number) => {
    const dc = theDC(), chosen = region(1);
    if (!dc || (emu.readArg(1) && !chosen?.shape)) return ERROR_REGION;
    if (!chosen) return mode === RGN_COPY ? change(dc, null) : ERROR_REGION;
    const shape = mode === RGN_COPY ? chosen.shape : combineBy(mode, dc.clip ?? EVERYWHERE, chosen.shape);
    return shape ? change(dc, shape) : ERROR_REGION;
  };
  gdi32.register('SelectClipRgn', 2, () => select(RGN_COPY));
  gdi32.register('ExtSelectClipRgn', 3, () => select(emu.readArg(2)));
  gdi32.register('OffsetClipRgn', 3, () => {
    const dc = theDC();
    return dc ? change(dc, dc.clip ? move(dc.clip, emu.readArg(1) | 0, emu.readArg(2) | 0) : null) : ERROR_REGION;
  });
  gdi32.register('GetClipRgn', 2, () => { // 1: there is one, 0: there is none, -1: error
    const dc = theDC(), target = region(1);
    if (!dc || !target?.shape) return -1;
    if (dc.clip) target.shape = dc.clip;
    return dc.clip ? 1 : 0;
  });

  gdi32.register('GetClipBox', 2, () => {
    const dc = theDC(), at = emu.readArg(1);
    if (!dc || !at) return ERROR_REGION;
    const shape = reachable(emu, dc), [left, top, right, bottom] = bounds(shape);
    const a = deviceToLogical(dc, left, top), b = deviceToLogical(dc, right, bottom);
    (shape.length ? [a.x, a.y, b.x, b.y] : [0, 0, 0, 0]).forEach((value, i) => emu.memory.writeU32(at + i * 4, value >>> 0));
    return kindOf(shape);
  });
  gdi32.register('RectVisible', 2, () => {
    const dc = theDC(), at = emu.readArg(1);
    const [box] = dc && at ? deviceBox(dc, [0, 4, 8, 12].map(offset => emu.memory.readI32(at + offset))) : [];
    return dc && box && touches(reachable(emu, dc), box) ? 1 : 0;
  });
  gdi32.register('PtVisible', 3, () => {
    const dc = theDC();
    if (!dc) return 0;
    const { x, y } = logicalToDevice(dc, emu.readArg(1) | 0, emu.readArg(2) | 0);
    return contains(reachable(emu, dc), x, y) ? 1 : 0;
  });
}
