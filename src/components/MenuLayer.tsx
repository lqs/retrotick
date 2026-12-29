import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { Emulator } from '../lib/emu/emulator';
import { paintMenuBar } from '../lib/emu/frame-dc';

/** The menu bar of a program, with what the program itself draws on it */
export function MenuLayer({ emu, width, children }: { emu: Emulator | null; width: number; children: ComponentChildren }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    if (!emu) return;
    const paint = () => {
      const canvas = ref.current;
      if (!canvas) return;
      canvas.width = width;
      canvas.height = canvas.parentElement!.offsetHeight;
      paintMenuBar(emu, canvas);
    };
    paint();
    emu.onFramePaint = paint;
    return () => { if (emu.onFramePaint === paint) emu.onFramePaint = undefined; };
  });

  return (
    <div style={{ position: 'relative' }}>
      {children}
      <canvas ref={ref} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }} />
    </div>
  );
}
