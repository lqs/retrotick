import { useLayoutEffect, useState } from 'preact/hooks';

interface Mark { before: string; text: string; css: Record<string, string> }

const EVENTS = ['focus', 'blur', 'select', 'selectionchange', 'input', 'scroll'];

/** What is selected in a text field stays visible without the focus, which browsers do not do themselves */
export function InactiveSelection({ field }: { field: { current: HTMLTextAreaElement | null } }) {
  const [mark, setMark] = useState<Mark | null>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    const update = () => {
      const { selectionStart: start, selectionEnd: end, value } = el;
      if (start === end || document.activeElement === el) { setMark(null); return; }
      const style = getComputedStyle(el), left = parseFloat(style.borderLeftWidth), top = parseFloat(style.borderTopWidth);
      setMark({
        before: value.slice(0, start), text: value.slice(start, end),
        css: {
          font: style.font, lineHeight: style.lineHeight, padding: style.padding, whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap, tabSize: style.tabSize,
          left: `${left}px`, top: `${top}px`, width: `${el.clientWidth}px`, height: `${el.clientHeight}px`,
          '--scroll': `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`,
        },
      });
    };
    for (const event of EVENTS) el.addEventListener(event, update);
    return () => { for (const event of EVENTS) el.removeEventListener(event, update); };
  }, []);
  if (!mark) return null;
  const { '--scroll': scroll, padding, whiteSpace, ...css } = mark.css;
  return (
    <div style={{ ...css, position: 'absolute', overflow: 'hidden', pointerEvents: 'none', color: 'transparent' }}>
      <div style={{ transform: scroll, padding, whiteSpace, boxSizing: 'border-box', width: '100%' }}>
        {mark.before}<span style={{ background: '#0A246A', color: '#FFF' }}>{mark.text}</span>
      </div>
    </div>
  );
}
