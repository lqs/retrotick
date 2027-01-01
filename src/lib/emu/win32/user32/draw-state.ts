import type { Emulator } from '../../emulator';
import { syncCanvasToDib } from '../../emu-window';
import { inPixels, sizeInPixels, toDrawing } from '../gdi32/scaling';
import type { BitmapInfo } from '../gdi32/types';
import { COLOR_BTNHIGHLIGHT, COLOR_BTNSHADOW, DT_NOCLIP, DT_NOPREFIX, DT_SINGLELINE, SM_CXICON, SYS_COLORS } from '../types';
import { drawIcon } from './icon';
import { drawText } from './draw-text';

const DST_COMPLEX = 0, DST_TEXT = 1, DST_PREFIXTEXT = 2, DST_ICON = 3, DST_BITMAP = 4;
const DSS_DISABLED = 0x20, DSS_MONO = 0x80;
const TRANSPARENT = 1;

const css = (color: number) => `rgb(${color & 0xFF},${(color >> 8) & 0xFF},${(color >> 16) & 0xFF})`;

/** The dark parts of a picture in one color */
function silhouette(source: OffscreenCanvas, color: string): OffscreenCanvas {
  const { width, height } = source, result = new OffscreenCanvas(width, height), ctx = result.getContext('2d')!;
  const picture = source.getContext('2d')!.getImageData(0, 0, width, height), { data } = picture;
  const LIGHT = 3 * 0xC0;
  for (let i = 0; i < data.length; i += 4) data[i + 3] = data[i + 3] >= 128 && data[i] + data[i + 1] + data[i + 2] < LIGHT ? 255 : 0;
  ctx.putImageData(picture, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return result;
}

/** DrawState: a text, icon, bitmap or drawing of the program, perhaps shown as not available */
export function registerDrawState(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  let rect = 0;

  for (const wide of [false, true]) {
    user32.register(`DrawState${wide ? 'W' : 'A'}`, 10, () => { // (dc, brush, callback, data, more data, x, y, width, height, flags)
      const [hdc, hbrush, callback, data, more] = [0, 1, 2, 3, 4].map(i => emu.readArg(i)), flags = emu.readArg(9), type = flags & 0xF;
      const dc = emu.getDC(hdc);
      if (!dc) return 0;
      const { x, y } = toDrawing(dc, emu.readArg(5) | 0, emu.readArg(6) | 0);
      let { x: width, y: height } = sizeInPixels(dc, emu.readArg(7) | 0, emu.readArg(8) | 0);

      const isText = type === DST_TEXT || type === DST_PREFIXTEXT;
      const text = !isText || !data ? '' : (wide ? memory.readUTF16String(data) : memory.readCString(data)).slice(0, more || undefined);
      const format = DT_SINGLELINE | DT_NOCLIP | (type === DST_TEXT ? DT_NOPREFIX : 0);
      const writeText = (measure: boolean) => {
        const DT_CALCRECT = 0x400;
        rect ||= emu.allocHeap(16);
        [0, 0, width, height].forEach((edge, i) => memory.writeU32(rect + i * 4, edge));
        inPixels(dc, () => drawText(emu, hdc, text, rect, format | (measure ? DT_CALCRECT : 0)));
        if (measure) { width ||= memory.readI32(rect + 8); height ||= memory.readI32(rect + 12); }
      };
      const bitmap = type === DST_BITMAP ? emu.handles.get<BitmapInfo>(data) : null;
      if (type === DST_BITMAP && !bitmap) return 0;
      if (isText && (!width || !height)) writeText(true);
      width ||= bitmap?.width ?? SM_CXICON;
      height ||= bitmap?.height ?? SM_CXICON;

      const layer = new OffscreenCanvas(Math.max(1, width), Math.max(1, height)), target = dc.ctx, { bkMode } = dc;
      dc.ctx = layer.getContext('2d', { willReadFrequently: true })!;
      dc.bkMode = TRANSPARENT;
      const finish = (drawn: number): number => {
        dc.ctx = target;
        dc.bkMode = bkMode;
        const ctx = dc.ctx; // makes a window current again
        if (flags & DSS_DISABLED) {
          ctx.drawImage(silhouette(layer, css(SYS_COLORS[COLOR_BTNHIGHLIGHT])), x + 1, y + 1);
          ctx.drawImage(silhouette(layer, css(SYS_COLORS[COLOR_BTNSHADOW])), x, y);
        } else if (flags & DSS_MONO) {
          ctx.drawImage(silhouette(layer, css(emu.getBrush(hbrush)?.color ?? 0)), x, y);
        } else ctx.drawImage(layer, x, y);
        syncCanvasToDib(emu, dc);
        emu.syncDCToCanvas(hdc);
        return drawn;
      };
      if (isText) writeText(false);
      else if (type === DST_ICON) inPixels(dc, () => drawIcon(emu, hdc, 0, 0, data, width, height));
      else if (bitmap) dc.ctx.drawImage(bitmap.canvas, 0, 0, width, height);
      else if (type === DST_COMPLEX && callback) return emu.tailCall(callback, [hdc, data, more, width, height], drawn => finish(drawn ? 1 : 0));
      return finish(1);
    });
  }
}
