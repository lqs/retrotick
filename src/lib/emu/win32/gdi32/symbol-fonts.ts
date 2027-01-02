// Fonts with pictures in place of letters. The browser knows their characters by their Unicode numbers.

/** Characters from a code on; a dot in the middle stands for one that has no number */
const from = (first: number, characters: string): [number, string][] => characters.split(' ').map((character, i): [number, string] => [first + i, character]);

const SYMBOL = new Map([
  ...from(0x20, '\u00A0 ! \u2200 # \u2203 % & \u220B ( ) \u2217 + , \u2212 . /'),
  ...from(0x40, '≅ Α Β Χ Δ Ε Φ Γ Η Ι ϑ Κ Λ Μ Ν Ο Π Θ Ρ Σ Τ Υ ς Ω Ξ Ψ Ζ [ ∴ ] ⊥ _ ‾ α β χ δ ε φ γ η ι ϕ κ λ μ ν ο π θ ρ σ τ υ ϖ ω ξ ψ ζ { | } ∼'),
  ...from(0xA0, '€ ϒ ′ ≤ ⁄ ∞ ƒ ♣ ♦ ♥ ♠ ↔ ← ↑ → ↓ ° ± ″ ≥ × ∝ ∂ • ÷ ≠ ≡ ≈ … ⏐ ⎯ ↵ ℵ ℑ ℜ ℘ ⊗ ⊕ ∅ ∩ ∪ ⊃ ⊇ ⊄ ⊂ ⊆ ∈ ∉'),
  ...from(0xD0, '∠ ∇ ® © ™ ∏ √ ⋅ ¬ ∧ ∨ ⇔ ⇐ ⇑ ⇒ ⇓ ◊ 〈 ® © ™ ∑ ⎛ ⎜ ⎝ ⎡ ⎢ ⎣ ⎧ ⎨ ⎩ ⎪'),
  ...from(0xF1, '〉 ∫ ⌠ ⎮ ⌡ ⎞ ⎟ ⎠ ⎤ ⎥ ⎦ ⎫ ⎬ ⎭'),
]);

const WINGDINGS = new Map([
  ...from(0x21, '✎ ✂ ✁ 👓 🔔 📖 🕯 ☎ ✆ ✉ 🖃 📪 📫 📬 📭 📁 📂 📄 🗏 🗐 🗄 ⌛ ⌨ 🖰 🖲 💻 🖴 💾 🖬 ✇ ✍'),
  ...from(0x40, '✍ ✌ 👌 👍 👎 ☜ ☞ ☝ ☟ 🖐 ☺ 😐 ☹ 💣 ☠ ⚐ 🏱 ✈ ☼ 💧 ❄ ✝ ✞ 🕈 ✠ ✡ ☪ ☯ ॐ ☸ ♈ ♉ ♊ ♋ ♌ ♍ ♎ ♏ ♐ ♑ ♒ ♓ & & ● ❍ ■ □ ❐ ❑ ❒ ⬧ ⧫ ◆ ❖ ⬥ ⌧ ⍓ ⌘ ❀ ✿ ❝ ❞'),
  ...from(0x80, '⓪ ① ② ③ ④ ⑤ ⑥ ⑦ ⑧ ⑨ ⑩ ⓿ ❶ ❷ ❸ ❹ ❺ ❻ ❼ ❽ ❾ ❿'),
  ...from(0x9E, '· • ▪ ○ ⭕ ◯ ◉ ◎ ❍ ▪ ◻ ▴ ✦ ★ ✶ ✴ ✹ ✵ ⌖ ⌖ ⟡ ⌑ ✧ ✪ ✰ 🕐 🕑 🕒 🕓 🕔 🕕 🕖 🕗 🕘 🕙 🕚 🕛'),
  ...from(0xD5, '⌫ ⌦ ◂ ▸ ▴ ▾ ⮈ ➲ ⮉ ⮋ ← → ↑ ↓ ↖ ↗ ↙ ↘ ⬅ ➔ ⬆ ⬇ ⬉ ⬈ ⬋ ⬊ ⇦ ⇨ ⇧ ⇩ ⬄ ⇳ ⬁ ⬀ ⬃ ⬂ ▫ ▫ ✗ ✓ ☒ ☑ ⊞'),
]);

/** The font with the parts of windows */
const MARLETT = new Map([...from(0x30, '🗕 🗖 🗗 ◂ ▸ ▴ ▾'), ...from(0x61, '✓ ✓'), ...from(0x67, '■ ●'), ...from(0x6E, '●'), ...from(0x72, '✕')]);

const FONTS = new Map([['symbol', SYMBOL], ['wingdings', WINGDINGS], ['marlett', MARLETT]]);
/** Programs may also use the numbers that Unicode keeps free for such fonts */
const PRIVATE_USE = 0xF000;

/** Text as the browser has to get it to show the characters of a font */
export function textInFont(text: string, faceName: string): string {
  const font = FONTS.get(faceName.toLowerCase());
  if (!font) return text;
  return Array.from({ length: text.length }, (_, i) => {
    const code = text.charCodeAt(i), character = code >= PRIVATE_USE && code <= PRIVATE_USE + 0xFF ? code - PRIVATE_USE : code;
    return font.get(character) ?? text[i];
  }).join('');
}

export const isSymbolFont = (faceName: string): boolean => FONTS.has(faceName.toLowerCase()) || /^(wingdings|webdings)/i.test(faceName);
