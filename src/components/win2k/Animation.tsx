import { useEffect, useMemo, useRef } from 'preact/hooks';
import type { AnimationState } from '../../lib/emu/win32/user32/types';
import { ACS_CENTER, ACS_TRANSPARENT } from '../../lib/emu/win32/types';
import { parseAviFrames, renderAviFrame } from '../../lib/avi';

/** The animation control: a silent AVI film without a frame */
export function Animation({ animation, style }: { animation: AnimationState; style: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { data, playing, first, last, repeat } = animation;
  const avi = useMemo(() => parseAviFrames(data), [data]);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d', { willReadFrequently: true });
    if (!ctx || !avi?.frames.length) return;
    let pixels: Uint8Array | null = null, frame = -1, rounds = 0;
    const end = Math.min(last, avi.frames.length - 1), start = Math.min(first, end);
    const draw = (to: number) => {
      if (to <= frame) { pixels = null; frame = -1; }
      while (frame < to) pixels = renderAviFrame(ctx, avi.frames[++frame], avi, pixels); // frames hold changes only
      if (!(style & ACS_TRANSPARENT)) return;
      const image = ctx.getImageData(0, 0, avi.width, avi.height), all = new Uint32Array(image.data.buffer), key = all[0];
      for (let i = 0; i < all.length; i++) if (all[i] === key) all[i] = 0;
      ctx.putImageData(image, 0, 0);
    };
    draw(start);
    if (!playing || start === end) return;
    const timer = setInterval(() => {
      if (frame < end) draw(frame + 1);
      else if (++rounds === repeat) clearInterval(timer);
      else draw(start);
    }, Math.max(avi.usPerFrame / 1000, 10));
    return () => clearInterval(timer);
  }, [avi, playing, first, last, repeat, style]);

  if (!avi?.frames.length) return null;
  const center = !!(style & ACS_CENTER);
  return (
    <div style={{ width: '100%', height: '100%', overflow: 'hidden', display: 'flex', alignItems: center ? 'center' : 'flex-start', justifyContent: center ? 'center' : 'flex-start' }}>
      <canvas ref={canvasRef} width={avi.width} height={avi.height} style={{ flexShrink: 0, imageRendering: 'pixelated' }} />
    </div>
  );
}
