import type { ComponentChildren, CSSProperties } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

/** The screen fonts of Windows are a little narrower than those of browsers. Text that was laid out for them is set closer when it does not fit */
const SPACINGS = ['', '-0.15px', '-0.3px', '-0.4px'];

/** Text that has to fit into the element around it. */
export function FittedText({ children, style }: { children: ComponentChildren; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current, room = element?.parentElement;
    if (!element || !room) return;
    const fits = SPACINGS.some(spacing => {
      element.style.letterSpacing = spacing;
      return element.offsetHeight <= room.clientHeight && element.scrollWidth <= room.clientWidth;
    });
    if (!fits) element.style.letterSpacing = '';
  });
  return <div ref={ref} style={style}>{children}</div>;
}
