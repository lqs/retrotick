// Plain text from Rich Text Format, and back in a single format

const SKIPPED = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'listtable', 'listoverridetable', 'generator']);
const CHARACTERS: Record<string, string> = {
  par: '\n', line: '\n', sect: '\n', page: '\n', row: '\n', cell: '\t', tab: '\t', emdash: '—', endash: '–', bullet: '•',
  lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', emspace: '\u2003', enspace: '\u2002',
};
const SYMBOLS: Record<string, string> = { '\\': '\\', '{': '{', '}': '}', '~': '\u00A0', '_': '\u2011', '\n': '\n', '\r': '\n' };

export const isRtf = (text: string): boolean => text.startsWith('{\\rtf');

/** `source` has one byte in each character; `decode` turns bytes of the code page of the text into characters */
export function textOfRtf(source: string, decode: (bytes: Uint8Array) => string): string {
  const outer: { isSkipped: boolean; fallback: number }[] = [], token = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|[\r\n]+|[^\\{}\r\n]+/gi;
  let isSkipped = false, fallback = 1, toSkip = 0, text = '', bytes: number[] = [];
  const flush = () => { if (bytes.length) text += decode(Uint8Array.from(bytes)); bytes = []; };
  const add = (characters: string) => {
    const kept = characters.slice(toSkip);
    toSkip = Math.max(0, toSkip - characters.length);
    if (!isSkipped) for (const character of kept) bytes.push(character.charCodeAt(0) & 0xFF);
  };
  const addUnicode = (characters: string) => { if (!isSkipped) { flush(); text += characters; } };
  for (const [whole, word, number, hex, symbol, brace] of source.matchAll(token)) {
    if (brace === '{') outer.push({ isSkipped, fallback });
    else if (brace) { ({ isSkipped, fallback } = outer.pop() ?? { isSkipped, fallback }); toSkip = 0; if (!outer.length) break; }
    else if (hex) add(String.fromCharCode(parseInt(hex, 16)));
    else if (symbol === '*') isSkipped = true;
    else if (symbol) { if (SYMBOLS[symbol]) addUnicode(SYMBOLS[symbol]); }
    else if (word === 'u') { addUnicode(String.fromCharCode(Number(number) & 0xFFFF)); toSkip = fallback; }
    else if (word === 'uc') fallback = Number(number ?? 1);
    else if (word === 'bin') token.lastIndex += Number(number ?? 0);
    else if (word) { if (SKIPPED.has(word)) isSkipped = true; else if (CHARACTERS[word]) addUnicode(CHARACTERS[word]); }
    else if (!/^[\r\n]/.test(whole)) add(whole);
  }
  flush();
  return text.replace(/\n$/, '');
}

export interface RtfFormat { face: string; halfPoints: number; bold: boolean; italic: boolean; underline: boolean; color: number | null }

export function rtfOfText(text: string, { face, halfPoints, bold, italic, underline, color }: RtfFormat): string {
  const escape = (part: string) => Array.from({ length: part.length }, (_, i) => {
    const character = part[i], code = part.charCodeAt(i);
    if ('\\{}'.includes(character)) return `\\${character}`;
    return character === '\n' ? '\\par\r\n' : character === '\t' ? '\\tab ' : code < 0x80 ? character : `\\u${code << 16 >> 16}?`;
  }).join('');
  const colors = color === null ? '' : `{\\colortbl ;\\red${color & 0xFF}\\green${color >> 8 & 0xFF}\\blue${color >> 16 & 0xFF};}\r\n`;
  const style = `${bold ? '\\b' : ''}${italic ? '\\i' : ''}${underline ? '\\ul' : ''}${color === null ? '' : '\\cf1'}`;
  return `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\fnil ${escape(face)};}}\r\n${colors}\\uc1\\pard\\f0\\fs${halfPoints}${style} ${escape(text)}\\par\r\n}\r\n`;
}
