import type { BitmapInfo } from '../../lib/emu/win32/gdi32/types';
import type { IconInfo } from '../../lib/emu/win32/user32/icon';

/** The icon or bitmap of a static control, by what its handle stands for */
export function StaticImage({ info, stretched }: { info: BitmapInfo | IconInfo | null; stretched: boolean }) {
  if (!info) return null;
  const fill = stretched ? { width: '100%', height: '100%' } : {};
  const icon = 'image' in info ? info.image : undefined, bitmap = 'canvas' in info ? info : undefined, picture = icon ?? bitmap;
  if (!picture) return 'dataUrl' in info && info.dataUrl ? <img src={info.dataUrl} style={{ imageRendering: 'pixelated', ...fill }} /> : null;
  const { width, height } = picture;
  const draw = (canvas: HTMLCanvasElement | null) => {
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    if (icon) ctx.putImageData(new ImageData(new Uint8ClampedArray(icon.pixels), width, height), 0, 0);
    else if (bitmap) ctx.drawImage(bitmap.canvas, 0, 0);
  };
  return <canvas ref={draw} width={width} height={height} style={{ flexShrink: 0, imageRendering: 'pixelated', ...fill }} />;
}
