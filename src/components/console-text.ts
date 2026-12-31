import { isFullwidth, type Emulator } from '../lib/emu/emulator';
import { charToCp437 } from '../lib/emu/cp437';
import { getDisplayedTextCursor, getTextModeCursorOverride } from '../lib/emu/dos/mouse';
import { VGA_FONT_8X16_ROM } from '../lib/emu/dos/vga-font-16';
import { getAnsiCodePage } from '../lib/emu/memory';
import { fillTextBitmap } from '../lib/emu/emu-render';
import { pixelFont } from '../lib/gdi/pixel-font';

type Color = [number, number, number];

const COLOR_COUNT = 16, DAC_MAX = 63;
const CHAR_WIDTH = 8, FONT_HEIGHT = 16, SMALL_FONT_HEIGHT = 8;
/** Bytes between two characters, and characters in a bank, of the font memory of a VGA */
const GLYPH_STRIDE = 32, BANK_CHARS = 256;
const SPACE = 0x20, DEFAULT_ATTRIBUTE = 0x07;
/** Line-drawing characters of CP437, which go on into the ninth column */
const FIRST_LINE_CHAR = 0xC0, LAST_LINE_CHAR = 0xDF;
/** Height of the pixel font for characters that the font of the PC does not have */
const OTHER_FONT_SIZE = 12;
const BLINK_MS = 500;

/** The colours of a Win32 console */
const WINDOWS_COLORS: Color[] = [
  [0, 0, 0], [0, 0, 128], [0, 128, 0], [0, 128, 128], [128, 0, 0], [128, 0, 128], [128, 128, 0], [192, 192, 192],
  [128, 128, 128], [0, 0, 255], [0, 255, 0], [0, 255, 255], [255, 0, 0], [255, 0, 255], [255, 255, 0], [255, 255, 255],
];

/** The 16 text colours: a DOS program may have changed its own */
export function consoleColors(emu: Emulator): Color[] {
  if (!emu.isDOS) return WINDOWS_COLORS;
  const { atcRegs, palette } = emu.vga;
  return Array.from({ length: COLOR_COUNT }, (_, i) => {
    const at = (atcRegs[i] & 0xFF) * 3, level = (value: number) => Math.round(value * 255 / DAC_MAX);
    return [level(palette[at]), level(palette[at + 1]), level(palette[at + 2])];
  });
}

/** Draw a character of the console that is not in the font of the PC, such as a Chinese one */
function drawOtherChar(ctx: CanvasRenderingContext2D, char: string, x: number, y: number, width: number): void {
  const font = pixelFont({ height: OTHER_FONT_SIZE, weight: 400, italic: false, underline: false, strikeout: false, faceName: '', codePage: getAnsiCodePage() }, OTHER_FONT_SIZE);
  const size = font?.size ?? FONT_HEIGHT;
  ctx.font = `${size}px ${font?.families ?? 'monospace'}`;
  ctx.textBaseline = 'top';
  const left = Math.max(0, Math.floor((width - ctx.measureText(char).width) / 2));
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, FONT_HEIGHT);
  ctx.clip();
  fillTextBitmap(ctx, char, x + left, y + Math.floor((FONT_HEIGHT - size) / 2), false);
  ctx.restore();
}

/** Draw the text screen of a DOS program or a Win32 console with the bitmap font of a PC */
export function drawTextMode(canvas: HTMLCanvasElement, emu: Emulator, cols: number, rows: number): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { isDOS, vga } = emu, colors = consoleColors(emu);
  const charHeight = isDOS && emu.charHeight === SMALL_FONT_HEIGHT ? SMALL_FONT_HEIGHT : FONT_HEIGHT;
  // Clocking Mode register, bit 0: text cells are 8 dots wide instead of 9
  const charWidth = isDOS && !(vga.seqRegs[1] & 0x01) ? CHAR_WIDTH + 1 : CHAR_WIDTH;
  const banks = vga.getCharMapBanks();
  const width = cols * charWidth, height = rows * charHeight;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  const image = ctx.createImageData(width, height), pixels = new Uint32Array(image.data.buffer);
  const packed = colors.map(([r, g, b]) => (0xFF000000 | b << 16 | g << 8 | r) >>> 0);
  const mouse = getTextModeCursorOverride(emu, cols, rows);
  const others: { char: string; x: number; y: number; width: number; color: Color }[] = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cell = mouse && mouse.row === row && mouse.col === col ? mouse : emu.consoleBuffer[row * cols + col];
      const char = cell?.char || SPACE, attr = cell?.attr ?? DEFAULT_ATTRIBUTE;
      const x = col * charWidth, y = row * charHeight;
      let foreground = attr & 0x0F, font = VGA_FONT_8X16_ROM, glyph = 0;
      if (isDOS) {
        let bank = banks.mapA;
        if (banks.fontSwitchActive) { // the bit of bright colours chooses the font
          if (!(attr & 0x08)) bank = banks.mapB;
          foreground &= 0x07;
        }
        font = vga.fontRAM;
        glyph = ((bank & 0x07) * BANK_CHARS + (char & 0xFF)) * GLYPH_STRIDE;
      } else {
        const code = char < SPACE ? SPACE : charToCp437(String.fromCharCode(char));
        if (code === undefined) others.push({ char: String.fromCharCode(char), x, y, width: isFullwidth(char) ? charWidth * 2 : charWidth, color: colors[foreground] });
        glyph = (code ?? SPACE) * FONT_HEIGHT;
      }
      const ink = packed[foreground], paper = packed[(attr >> 4) & 0x0F];
      const goesOn = char >= FIRST_LINE_CHAR && char <= LAST_LINE_CHAR;
      for (let line = 0; line < charHeight; line++) {
        const bits = font[glyph + line];
        let at = (y + line) * width + x;
        for (let bit = 0x80; bit; bit >>= 1) pixels[at++] = bits & bit ? ink : paper;
        if (charWidth > CHAR_WIDTH) pixels[at] = goesOn && bits & 1 ? ink : paper;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
  for (const other of others) {
    ctx.fillStyle = `rgb(${other.color})`;
    drawOtherChar(ctx, other.char, other.x, other.y, other.width);
  }

  // The cursor of the BIOS, or that of the mouse driver, which share one
  const cursor = getDisplayedTextCursor(emu, cols, rows);
  const start = Math.min(cursor.start, charHeight - 1), end = Math.min(cursor.end, charHeight - 1);
  if (cursor.disabled || start > end || Math.floor(Date.now() / BLINK_MS) % 2) return;
  const color = (emu.consoleBuffer[cursor.y * cols + cursor.x]?.attr ?? DEFAULT_ATTRIBUTE) & 0x0F;
  ctx.fillStyle = `rgb(${colors[color || DEFAULT_ATTRIBUTE]})`;
  ctx.fillRect(cursor.x * charWidth, cursor.y * charHeight + start, charWidth, end - start + 1);
}
