const LCMAP_LOWERCASE = 0x00000100, LCMAP_UPPERCASE = 0x00000200;
const LCMAP_HIRAGANA = 0x00100000, LCMAP_KATAKANA = 0x00200000, LCMAP_HALFWIDTH = 0x00400000, LCMAP_FULLWIDTH = 0x00800000;
const WIDTH_OFFSET = 0xFEE0, KANA_OFFSET = 0x60;

/** A change of case that keeps the length, as Windows does it */
const change = (char: string, to: string) => (to.length === char.length ? to : char);
const shift = (text: string, range: RegExp, by: number) => text.replace(range, char => String.fromCharCode(char.charCodeAt(0) + by));

/** Full-width katakana for a half-width one, which its sound mark may follow */
const widen = (kana: string) => kana.normalize('NFKC').replace('\u3099', '\u309B').replace('\u309A', '\u309C');
let narrowKana: Map<string, string> | undefined;
function narrow(char: string): string {
  if (!narrowKana) {
    narrowKana = new Map();
    for (let code = 0xFF61; code <= 0xFF9F; code++) {
      const half = String.fromCharCode(code);
      for (const kana of [half, half + '\uFF9E', half + '\uFF9F']) if (widen(kana).length === 1) narrowKana.set(widen(kana), kana);
    }
  }
  return narrowKana.get(char) ?? char;
}

/** The changes to a text that LCMapString offers, apart from sort keys */
export function mapText(text: string, flags: number): string {
  if (flags & LCMAP_LOWERCASE) text = text.replace(/[^]/g, char => change(char, char.toLowerCase()));
  if (flags & LCMAP_UPPERCASE) text = text.replace(/[^]/g, char => change(char, char.toUpperCase()));
  if (flags & LCMAP_FULLWIDTH) {
    text = shift(text, /[!-~]/g, WIDTH_OFFSET).replace(/ /g, '\u3000').replace(/[\uFF61-\uFF9D][\uFF9E\uFF9F]?|[\uFF9E\uFF9F]/g, widen);
  }
  if (flags & LCMAP_HIRAGANA) text = shift(text, /[\u30A1-\u30F6]/g, -KANA_OFFSET);
  if (flags & LCMAP_KATAKANA) text = shift(text, /[\u3041-\u3096]/g, KANA_OFFSET);
  if (flags & LCMAP_HALFWIDTH) {
    text = shift(text, /[\uFF01-\uFF5E]/g, -WIDTH_OFFSET).replace(/\u3000/g, ' ').replace(/[\u3001-\u30FC]/g, narrow);
  }
  return text;
}
