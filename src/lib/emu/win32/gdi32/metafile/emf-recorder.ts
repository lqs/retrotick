import type { Emulator } from '../../../emulator';
import type { Box } from '../../../rect-list';
import { HORZSIZE_MM, PS_GEOMETRIC, VERTSIZE_MM } from '../../types';
import type { BrushInfo } from '../types';
import { canvasDib } from './dib-data';
import {
  EMF_HEADER_SIZE, EMF_SIGNATURE, EMF_VERSION, EMR_CREATEBRUSHINDIRECT, EMR_CREATEDIBPATTERNBRUSHPT, EMR_CREATEMONOBRUSH, EMR_CREATEPALETTE, EMR_CREATEPEN,
  EMR_DELETEOBJECT, EMR_EOF, EMR_EXTCREATEFONTINDIRECTW, EMR_EXTCREATEPEN, EMR_HEADER, packed, PER_MILLIMETER, RECORD_HEADER, STOCK_OBJECT, utf16,
} from './emf-format';
import { dibHeaderSizeOf, VERSION_3, withScratch } from './format';

const OBJ_PEN = 1, OBJ_BRUSH = 2, OBJ_PAL = 5, OBJ_FONT = 6;
const SIZEOF_LOGFONTW = 92, EXTLOGFONTW_REST = 228, DIB_RGB_COLORS = 0, BS_HATCHED = 2, BS_NULL = 1, PS_STYLES = 0xF;
const PALETTE_IN_EOF = 20;

/** What an enhanced metafile device context has recorded so far */
export class EnhancedRecorder {
  private records: Uint8Array[] = [];
  private slots: number[] = [];
  private palette: Uint8Array = new Uint8Array(0);
  /** Everything drawn, in pixels, the last ones included */
  private bounds: Box | null = null;

  /** `file`: where CloseEnhMetaFile writes the metafile as well; `frame`: the size given by the program */
  constructor(private emu: Emulator, readonly file: string | null, private frame: number[] | null, private description: string) {}

  add(type: number, numbers: number[] = [], ...parts: Uint8Array[]): void {
    const body = packed(numbers, ...parts), record = new Uint8Array(RECORD_HEADER + body.length), view = new DataView(record.buffer);
    view.setUint32(0, type, true);
    view.setUint32(4, record.length, true);
    record.set(body, RECORD_HEADER);
    this.records.push(record);
  }

  /** Notes that an area in pixels is drawn on, and returns it in the form that records have */
  cover(points: { x: number; y: number }[], around = 0): number[] {
    if (!points.length) return [0, 0, -1, -1];
    const xs = points.map(({ x }) => x), ys = points.map(({ y }) => y), low = (all: number[]) => all.reduce((a, b) => Math.min(a, b)), high = (all: number[]) => all.reduce((a, b) => Math.max(a, b));
    const box: Box = [Math.floor(low(xs) - around), Math.floor(low(ys) - around), Math.ceil(high(xs) + around), Math.ceil(high(ys) + around)];
    const all = this.bounds;
    this.bounds = all ? [Math.min(all[0], box[0]), Math.min(all[1], box[1]), Math.max(all[2], box[2]), Math.max(all[3], box[3])] : box;
    return box;
  }

  /** The number under which the metafile knows an object, which is recorded when it is new */
  object(handle: number): number | null {
    if (handle >= STOCK_OBJECT) return handle;
    const known = this.slots.indexOf(handle);
    if (known >= 0) return known + 1;
    const free = this.slots.indexOf(0), slot = free >= 0 ? free : this.slots.length;
    if (!this.describe(handle, slot + 1)) return null;
    this.slots[slot] = handle;
    return slot + 1;
  }
  known(handle: number): number | null { const slot = this.slots.indexOf(handle); return handle && slot >= 0 ? slot + 1 : null; }

  deleted(handle: number): void {
    const number = this.known(handle);
    if (!number) return;
    this.add(EMR_DELETEOBJECT, [number]);
    this.slots[number - 1] = 0;
  }

  finish(): Uint8Array {
    const entries = this.palette.length / 4, last = PALETTE_IN_EOF + this.palette.length;
    this.add(EMR_EOF, [entries, PALETTE_IN_EOF - 4], this.palette, packed([last]));
    const { emu } = this, text = utf16(this.description), size = EMF_HEADER_SIZE + (text.length + 3 & ~3);
    const bounds = this.bounds ?? [0, 0, -1, -1], device = [emu.screenWidth, emu.screenHeight], millimeters = [HORZSIZE_MM, VERTSIZE_MM];
    const frame = this.frame ?? bounds.map((edge, i) => Math.round(edge * millimeters[i & 1] * PER_MILLIMETER / device[i & 1]));
    const all = new Uint8Array(size + this.records.reduce((sum, record) => sum + record.length, 0));
    all.set(packed([
      EMR_HEADER, size, ...bounds, ...frame, EMF_SIGNATURE, EMF_VERSION, all.length, this.records.length + 1, this.slots.length + 1,
      this.description.length, this.description ? EMF_HEADER_SIZE : 0, entries, ...device, ...millimeters, 0, 0, 0, ...millimeters.map(value => value * 1000),
    ], text));
    let at = size;
    for (const record of this.records) { all.set(record, at); at += record.length; }
    return all;
  }

  /** Records how to make an object again; false when a metafile cannot hold it */
  private describe(handle: number, number: number): boolean {
    const { emu } = this, { memory } = emu, gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args);
    switch (gdi('GetObjectType', handle)) {
      case OBJ_PEN: {
        const pen = emu.getPen(handle);
        if (!pen) return false;
        if (pen.style & ~PS_STYLES || pen.cosmetic) this.add(EMR_EXTCREATEPEN, [number, 0, 0, 0, 0, pen.style, pen.style & PS_GEOMETRIC ? pen.width : 1, 0, pen.color, 0, 0]);
        else this.add(EMR_CREATEPEN, [number, pen.style, pen.width, 0, pen.color]);
        return true;
      }
      case OBJ_BRUSH: this.brush(emu.getBrush(handle), number); return true;
      case OBJ_FONT: return withScratch(emu, SIZEOF_LOGFONTW, at => {
        if (!gdi('GetObjectW', handle, SIZEOF_LOGFONTW, at)) return false;
        this.add(EMR_EXTCREATEFONTINDIRECTW, [number], memory.slice(at, SIZEOF_LOGFONTW), new Uint8Array(EXTLOGFONTW_REST));
        return true;
      });
      case OBJ_PAL: {
        const count = gdi('GetPaletteEntries', handle, 0, 0, 0);
        this.palette = withScratch(emu, count * 4, at => (gdi('GetPaletteEntries', handle, 0, count, at), memory.slice(at, count * 4)));
        this.add(EMR_CREATEPALETTE, [number, VERSION_3 | count << 16], this.palette);
        return true;
      }
      default: return false;
    }
  }

  private brush(brush: BrushInfo | null, number: number): void {
    const pattern = brush?.style === BS_HATCHED ? null : brush?.patternBitmap;
    if (!brush || !pattern) {
      this.add(EMR_CREATEBRUSHINDIRECT, [number, !brush || brush.isNull ? BS_NULL : brush.style ?? 0, brush?.color ?? 0, brush?.hatch ?? 0]);
      return;
    }
    const dib = canvasDib(pattern), header = dibHeaderSizeOf(dib), start = RECORD_HEADER + 24;
    this.add(brush.monochrome ? EMR_CREATEMONOBRUSH : EMR_CREATEDIBPATTERNBRUSHPT, [number, DIB_RGB_COLORS, start, header, start + header, dib.length - header], dib);
  }
}
