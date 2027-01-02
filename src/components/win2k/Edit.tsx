import { useRef, useEffect, useLayoutEffect } from 'preact/hooks';
import { InactiveSelection } from './inactive-selection';

interface EditProps {
  text?: string;
  fontCSS: string;
  fontColor?: string | null;
  multiline?: boolean;
  password?: boolean;
  readonly?: boolean;
  sunken?: boolean;
  thinBorder?: boolean;
  bgColor?: string | null;
  /** Take the focus when it appears */
  takesFocus?: boolean;
  /** Selected text can be seen without the focus too */
  showsSelection?: boolean;
  selection?: [start: number, end: number];
  onTextChange?: (text: string) => void;
  onRef?: (el: HTMLTextAreaElement | HTMLInputElement | null) => void;
}

/** The browser ends lines with \n alone */
const normalize = (text: string): string => text.replace(/\r\n?/g, '\n');

export function Edit({ text, fontCSS, fontColor, multiline, password, readonly, sunken, thinBorder, bgColor, takesFocus = true, selection, showsSelection, onTextChange, onRef }: EditProps) {
  const bg = bgColor || (readonly ? '#D4D0C8' : '#FFF');
  const borderStyle = sunken
    ? { border: '1px solid', borderColor: '#808080 #FFF #FFF #808080', boxShadow: 'inset 1px 1px 0 #404040, inset -1px -1px 0 #D4D0C8' }
    : thinBorder
    ? { border: '1px solid #808080' }
    : { border: 'none' };

  const commonStyle = {
    appearance: 'none' as const, display: 'block' as const,
    width: '100%', height: '100%', background: bg, boxSizing: 'border-box' as const,
    ...borderStyle,
    font: fontCSS,
    ...(fontColor ? { color: fontColor } : {}),
    padding: '4px 2px', resize: 'none' as const, outline: 'none',
  };

  const editable = !readonly && !!onTextChange;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const ref = multiline ? textareaRef : inputRef;
  /** What the user typed and the `text` property has not caught up with */
  const typed = useRef<string[]>([]);

  // Show a text that the program has set
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wanted = normalize(text || ''), echo = typed.current.indexOf(wanted);
    if (echo >= 0) {
      typed.current.splice(0, echo + 1);
      return;
    }
    typed.current.length = 0;
    if (normalize(el.value) === wanted) return;
    el.value = wanted;
    // Setting .value moves cursor to end — reset to beginning
    // (EM_SETSEL will override if the emulator needs a different position)
    el.selectionStart = el.selectionEnd = 0;
  }, [text]);

  // Auto-focus editable Edit controls on mount
  useEffect(() => {
    if (editable && takesFocus) ref.current?.focus();
    // Otherwise the cursor is at the end
    ref.current?.setSelectionRange(...selection ?? [0, 0]);
  }, []);

  // Expose DOM element to parent via onRef callback. A layout effect, so that the
  // cleanup of a replaced control runs before its successor reports its element
  useLayoutEffect(() => {
    if (onRef) onRef(ref.current);
    return () => { if (onRef) onRef(null); };
  }, []);

  const onInput = editable ? (e: Event) => {
    const { value } = e.target as HTMLTextAreaElement | HTMLInputElement;
    typed.current.push(normalize(value));
    onTextChange(value);
  } : undefined;

  if (multiline) {
    const area = <textarea ref={textareaRef} readOnly={!editable} onInput={onInput} style={commonStyle} />;
    return showsSelection ? <div style={{ position: 'relative', width: '100%', height: '100%' }}>{area}<InactiveSelection field={textareaRef} /></div> : area;
  }

  const inputProps = { ref: inputRef, readOnly: !editable, onInput, style: commonStyle };
  return password ? <input type="password" {...inputProps} /> : <input type="text" {...inputProps} />;
}
