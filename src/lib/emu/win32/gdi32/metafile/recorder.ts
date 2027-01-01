import type { Emulator } from '../../../emulator';
import { canvasDib } from './dib-data';
import {
  FACE_NAME_SIZE, HEADER_SIZE, HEADER_WORDS, LOGFONT_BYTES_AT, LOGFONT_NAME_AT,
  MAX_RECORD_AT, MEMORY_METAFILE, META_CREATEBRUSHINDIRECT, META_CREATEFONTINDIRECT, META_CREATEPALETTE, META_CREATEPENINDIRECT,
  META_CREATEREGION, META_DELETEOBJECT, META_DIBCREATEPATTERNBRUSH, META_EOF, OBJECTS_AT, REGION_OBJECT, SIZE_AT,
  SIZEOF_LOGFONTA, VERSION_3, VERSION_AT, withScratch,
} from './format';

const OBJ_PEN = 1, OBJ_BRUSH = 2, OBJ_PAL = 5, OBJ_FONT = 6, OBJ_REGION = 8;
const BS_DIBPATTERN = 5, DIB_RGB_COLORS = 0;
const RGNDATAHEADER_SIZE = 32;

/** What a metafile device context has recorded so far */
export class Recorder {
  private bytes = new Uint8Array(0x1000);
  private used = HEADER_SIZE;
  private maxRecord = 0;
  private slots: number[] = [];

  /** `file`: where CloseMetaFile writes the metafile as well */
  constructor(private emu: Emulator, readonly file: string | null) {}

  private gdi(name: string, ...args: number[]): number { return this.emu.callApi(`GDI32.DLL:${name}`, ...args); }

  /** Adds a record; `words` stand as in the file, `data` follows them */
  add(code: number, words: number[] = [], data?: Uint8Array): void {
    const size = 6 + words.length * 2 + ((data?.length ?? 0) + 1 & ~1);
    if (this.used + size > this.bytes.length) {
      const larger = new Uint8Array(Math.max(this.bytes.length * 2, this.used + size));
      larger.set(this.bytes);
      this.bytes = larger;
    }
    const view = new DataView(this.bytes.buffer, this.used, size);
    view.setUint32(0, size / 2, true);
    view.setUint16(4, code, true);
    words.forEach((word, i) => view.setUint16(6 + i * 2, word & 0xFFFF, true));
    if (data) this.bytes.set(data, this.used + 6 + words.length * 2);
    this.used += size;
    this.maxRecord = Math.max(this.maxRecord, size / 2);
  }

  /** The number under which the metafile knows an object, which is recorded when it is new */
  object(handle: number): number | null {
    const known = this.slots.indexOf(handle);
    if (known >= 0) return known;
    if (!this.describe(handle)) return null;
    const free = this.slots.indexOf(0), slot = free >= 0 ? free : this.slots.length;
    this.slots[slot] = handle;
    return slot;
  }

  deleted(handle: number): void {
    const slot = this.slots.indexOf(handle);
    if (!handle || slot < 0) return;
    this.add(META_DELETEOBJECT, [slot]);
    this.slots[slot] = 0;
  }

  finish(): Uint8Array {
    this.add(META_EOF);
    const view = new DataView(this.bytes.buffer);
    [MEMORY_METAFILE, HEADER_WORDS, VERSION_3].forEach((word, i) => view.setUint16(i * 2, word, true));
    view.setUint16(VERSION_AT, VERSION_3, true);
    view.setUint32(SIZE_AT, this.used / 2, true);
    view.setUint16(OBJECTS_AT, this.slots.length, true);
    view.setUint32(MAX_RECORD_AT, this.maxRecord, true);
    return this.bytes.slice(0, this.used);
  }

  /** Records how to make an object again; false when a metafile cannot hold it */
  private describe(handle: number): boolean {
    const { emu } = this, { memory } = emu, type = this.gdi('GetObjectType', handle);
    if (type === OBJ_REGION) return this.describeRegion(handle);
    if (type === OBJ_PAL) {
      const count = this.gdi('GetPaletteEntries', handle, 0, 0, 0);
      withScratch(emu, count * 4, entries => {
        this.gdi('GetPaletteEntries', handle, 0, count, entries);
        this.add(META_CREATEPALETTE, [VERSION_3, count], memory.slice(entries, count * 4));
      });
      return true;
    }
    if (type !== OBJ_PEN && type !== OBJ_BRUSH && type !== OBJ_FONT) return false;
    return withScratch(emu, SIZEOF_LOGFONTA, at => {
      if (!this.gdi('GetObjectA', handle, SIZEOF_LOGFONTA, at)) return false;
      const long = (i: number) => memory.readU32(at + i * 4);
      if (type === OBJ_PEN) this.add(META_CREATEPENINDIRECT, [long(0), long(1), long(2), long(3), long(3) >>> 16]);
      else if (type === OBJ_FONT) {
        const name = memory.readCString(at + LOGFONT_NAME_AT).length;
        this.add(META_CREATEFONTINDIRECT, [0, 1, 2, 3, 4].map(long),
          memory.slice(at + LOGFONT_BYTES_AT, LOGFONT_NAME_AT - LOGFONT_BYTES_AT + Math.min(FACE_NAME_SIZE, name * 2 + 1)));
      } else {
        const pattern = emu.getBrush(handle)?.patternBitmap;
        if (pattern) this.add(META_DIBCREATEPATTERNBRUSH, [BS_DIBPATTERN, DIB_RGB_COLORS], canvasDib(pattern));
        else this.add(META_CREATEBRUSHINDIRECT, [long(0), long(1), long(1) >>> 16, long(2)]);
      }
      return true;
    });
  }

  private describeRegion(handle: number): boolean {
    const { emu } = this, { memory } = emu, size = this.gdi('GetRegionData', handle, 0, 0);
    return withScratch(emu, size, data => {
      this.gdi('GetRegionData', handle, size, data);
      const words: number[] = [], count = memory.readU32(data + 8);
      let bands = 0;
      const bounds = [0, 1, 2, 3].map(i => memory.readU32(data + 16 + i * 4));
      for (let i = 0; i < count; i++) {
        const [left, top, right, bottom] = [0, 1, 2, 3].map(side => memory.readU32(data + RGNDATAHEADER_SIZE + (i * 4 + side) * 4));
        words.push(2, top, bottom, left, right, 2);
        bands++;
      }
      this.add(META_CREATEREGION, [0, REGION_OBJECT, 0, 0, 22 + words.length * 2, bands, 2, ...bounds, ...words]);
      return true;
    });
  }
}
