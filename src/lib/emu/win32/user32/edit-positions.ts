// Where the characters of a text field of the page are, for programs that ask edit controls

type Field = HTMLInputElement | HTMLTextAreaElement;
interface Place { x: number; y: number }

const COPIED = [
  'font', 'letterSpacing', 'tabSize', 'textIndent', 'padding', 'borderTopWidth', 'borderLeftWidth', 'borderRightWidth', 'borderStyle', 'boxSizing', 'lineHeight',
] as const;

/** Lay the text of a field out as the browser does in the field, and look at it */
function withCopy<T>(field: Field, look: (place: (index: number) => Place, length: number) => T): T {
  const copy = document.createElement('div'), style = getComputedStyle(field), isMultiline = field instanceof HTMLTextAreaElement;
  for (const name of COPIED) copy.style[name] = style[name];
  Object.assign(copy.style, {
    position: 'fixed', left: '0', top: '0', visibility: 'hidden', width: `${field.clientWidth + field.clientLeft * 2}px`,
    whiteSpace: isMultiline ? 'pre-wrap' : 'pre', overflowWrap: 'break-word',
  });
  const text = document.createTextNode(`${field.value}\u200B`); // the end of the text has a place as well
  copy.append(text);
  document.body.append(copy);
  const range = document.createRange(), origin = copy.getBoundingClientRect();
  const place = (index: number): Place => {
    range.setStart(text, index);
    range.setEnd(text, index + 1);
    const box = range.getClientRects()[0] ?? range.getBoundingClientRect();
    return { x: Math.round(box.left - origin.left - field.clientLeft - field.scrollLeft), y: Math.round(box.top - origin.top - field.clientTop - field.scrollTop) };
  };
  const result = look(place, field.value.length);
  copy.remove();
  return result;
}

/** Upper left corner of a character in the client area; null after the end of the text */
export const placeOfCharacter = (field: Field, index: number): Place | null =>
  withCopy(field, (place, length) => (index >= 0 && index <= length ? place(index) : null));

export interface TextLine extends Place { text: string }

/** The lines of a field as they are broken on the page */
export function linesOf(field: Field): TextLine[] {
  return withCopy(field, (place, length) => {
    const lines: TextLine[] = [];
    let line: TextLine | undefined;
    for (let i = 0; i < length; i++) {
      const at = place(i), character = field.value[i];
      if (character === '\n') { line = undefined; continue; }
      if (!line || at.y > line.y) lines.push(line = { ...at, text: '' });
      line.text += character;
    }
    return lines;
  });
}

/** The character nearest to a place */
export function characterAt(field: Field, { x, y }: Place): number {
  return withCopy(field, (place, length) => {
    let low = 0, high = length; // the last character that is not after the place
    while (low < high) {
      const middle = (low + high + 1) >> 1, at = place(middle), height = parseFloat(getComputedStyle(field).lineHeight) || parseFloat(getComputedStyle(field).fontSize);
      if (at.y > y || (at.y + height > y && at.x > x)) high = middle - 1; else low = middle;
    }
    return low;
  });
}
