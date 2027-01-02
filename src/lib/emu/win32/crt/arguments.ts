import type { Emulator } from '../../emulator';

/** The command line taken apart as the C runtime does it: quotes hold words together, and a backslash before a quote makes it a character */
export function splitArguments(text: string): string[] {
  const words: string[] = [];
  let word: string | null = null, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      let end = i;
      while (text[end] === '\\') end++;
      const count = end - i, beforeQuote = text[end] === '"';
      word = (word ?? '') + '\\'.repeat(beforeQuote ? count >> 1 : count);
      i = end - 1;
      if (beforeQuote && count & 1) { word += '"'; i = end; }
    } else if (c === '"') { quoted = !quoted; word ??= ''; }
    else if (!quoted && (c === ' ' || c === '\t')) { if (word !== null) words.push(word); word = null; }
    else word = (word ?? '') + c;
  }
  if (word !== null) words.push(word);
  return words;
}

export const programArguments = (emu: Emulator): string[] => [emu.exePath || emu.exeName, ...splitArguments(emu.commandLine || '')];

/** Write argv into the memory of the program; returns its address */
export function writeArguments(emu: Emulator, wide: boolean): number {
  const words = programArguments(emu), list = emu.allocHeap((words.length + 1) * 4);
  words.forEach((word, i) => {
    const at = emu.allocHeap((word.length + 1) * 2);
    if (wide) emu.memory.writeUTF16String(at, word); else emu.memory.writeCString(at, word);
    emu.memory.writeU32(list + i * 4, at);
  });
  emu.memory.writeU32(list + words.length * 4, 0);
  return list;
}
