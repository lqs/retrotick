/** Texts that have to be there before they say something about a whole file */
const ENOUGH_TEXTS = 12, ENOUGH_CHARACTERS = 40;
/** Hangul fills the rows up to this one; Chinese text is spread over those behind it as well */
const LAST_HANGUL_ROW = 0xC8, MIN_CHINESE_SHARE = 0.15;

const between = (byte: number, first: number, last: number) => byte >= first && byte <= last;
const isText = (byte: number) => between(byte, 0x20, 0x7E) || byte >= 0x81 || byte === 9 || byte === 10 || byte === 13;

/**
 * Encoding of the East Asian texts in the data of a program, or null without any. Only
 * zero-terminated texts count that are valid throughout and have two characters of the
 * script in a row, and they must use many different ones: pictures and tables repeat a few.
 */
export function encodingOfTexts(data: Uint8Array): string | null {
  let twoByteTexts = 0, japaneseTexts = 0;
  const characters = new Set<number>(), kanas = new Set<number>();
  for (let start = 0, end = 0; end < data.length; end++) {
    if (isText(data[end])) continue;
    if (!data[end] && end - start >= 4) {
      let euc = true, eucRun = 0, eucLongest = 0, kana = true, kanaRun = 0, kanaLongest = 0;
      const found: number[] = [], foundKana: number[] = [];
      for (let i = start; euc && i < end; i++) {
        if (data[i] < 0x80) { eucRun = 0; continue; }
        const lead = data[i], trail = data[++i];
        euc = i < end && between(lead, 0xA1, 0xF7) && trail >= 0xA1;
        if (!between(lead, 0xB0, 0xD7)) { eucRun = 0; continue; }
        eucLongest = Math.max(eucLongest, ++eucRun);
        found.push(lead << 8 | trail);
      }
      for (let i = start; kana && i < end; i++) {
        if (data[i] < 0x80 || between(data[i], 0xA1, 0xDF)) { kanaRun = 0; continue; }
        const lead = data[i], trail = data[++i];
        kana = i < end && trail >= 0x40 && trail <= 0xFC;
        const isKana = (lead === 0x82 && between(trail, 0x9F, 0xF1)) || (lead === 0x83 && between(trail, 0x40, 0x96));
        kanaRun = isKana ? kanaRun + 1 : 0;
        if (isKana) foundKana.push(lead << 8 | trail);
        kanaLongest = Math.max(kanaLongest, kanaRun);
      }
      if (euc && eucLongest >= 2) { twoByteTexts++; found.forEach(code => characters.add(code)); }
      else if (kana && kanaLongest >= 2) { japaneseTexts++; foundKana.forEach(code => kanas.add(code)); }
    }
    start = end + 1;
  }
  if (japaneseTexts > twoByteTexts) return japaneseTexts >= ENOUGH_TEXTS && kanas.size >= ENOUGH_CHARACTERS ? 'shift-jis' : null;
  if (twoByteTexts < ENOUGH_TEXTS || characters.size < ENOUGH_CHARACTERS) return null;
  const behindHangul = [...characters].filter(code => code >> 8 > LAST_HANGUL_ROW).length;
  return behindHangul >= characters.size * MIN_CHINESE_SHARE ? 'gbk' : 'euc-kr';
}
