import type { GdiFont } from './font';

// Windows draws its small screen fonts from bitmaps. Fusion Pixel Font takes their place:
// its outlines fall on whole pixels at the sizes below.

const FAMILY = 'Fusion Pixel';
const CJK_BY_CODE_PAGE = new Map([[932, 'ja'], [936, 'zh_hans'], [949, 'ko'], [950, 'zh_hant']]);

/** Character heights drawn with a font of `size` pixels, and where its baseline is */
const SIZES = [
  { size: 10, from: 9, to: 10, baseline: 9 },
  { size: 12, from: 11, to: 12, baseline: 10 },
];

const SYMBOL_CHARSET = 2;
// Faces that have a look of their own, or a width that programs count on
const OTHER_FACES = /symbol|dings|marlett|monotype sorts|courier|fixedsys|terminal|consol|typewriter|system fixed|serif$|^roman|^times|tms rmn|garamond|bookman|century|palatino|cambria|georgia|antiqua|script/i;
const SANS_SERIF = /sans serif$/i;
/** East Asian faces where Latin letters are half as wide as the others */
const HALF_WIDTH_LATIN = /^(@?)(宋体|新宋体|n?simsun|黑体|simhei|仿宋.*|fangsong.*|楷体.*|細明體|mingliu|標楷體|ms gothic|ms mincho|ＭＳ ゴシック|ＭＳ 明朝|gulimche|dotumche|batangche|굴림체|돋움체|바탕체)$/i;

const loaded = new Set<string>();
const loading = new Map<string, Promise<void>>();

function load(name: string): Promise<void> {
  let promise = loading.get(name);
  if (!promise) {
    const face = new FontFace(`${FAMILY} ${name}`, `url(${import.meta.env.BASE_URL}fonts/fusion-pixel-${name}.woff2)`);
    promise = face.load().then(() => {
      document.fonts.add(face);
      loaded.add(name);
    }).catch(e => {
      loading.delete(name);
      console.warn(`Failed to load the pixel font ${name}:`, e);
    });
    loading.set(name, promise);
  }
  return promise;
}

const namesFor = (codePage: number): string[] => {
  const language = CJK_BY_CODE_PAGE.get(codePage);
  return SIZES.flatMap(({ size }) => (language ? [`${size}-latin`, `${size}-${language}`] : [`${size}-latin`]));
};

/** Load the fonts for text of this code page. Until then it is drawn with fonts of the browser. */
export async function loadPixelFonts(codePage: number): Promise<void> {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return;
  await Promise.all(namesFor(codePage).map(load));
}

/** Font size and families that stand for a small font of Windows, or null when there is none */
export function pixelFont(font: GdiFont, height: number): { size: number; families: string } | null {
  if (font.italic || font.charset === SYMBOL_CHARSET) return null;
  if (OTHER_FACES.test(font.faceName) && !SANS_SERIF.test(font.faceName)) return null;
  const entry = SIZES.find(s => height >= s.from && height <= s.to);
  if (!entry) return null;
  const names = namesFor(font.codePage ?? 0).filter(name => name.startsWith(`${entry.size}-`));
  if (!names.every(name => loaded.has(name))) return null;
  if (HALF_WIDTH_LATIN.test(font.faceName.trim())) names.reverse();
  return { size: entry.size, families: names.map(name => `"${FAMILY} ${name}"`).join(', ') };
}

/** Baseline below the top of the text when `cssFont` is a pixel font, or null */
export function pixelBaseline(cssFont: string): number | null {
  const match = new RegExp(`(\\d+)px "?${FAMILY}`).exec(cssFont);
  return match ? SIZES.find(s => s.size === Number(match[1]))?.baseline ?? null : null;
}
