// Hue, luminosity and saturation as the color dialog of Windows counts them: 0 to 240

export const HLS_MAX = 240;
const RGB_MAX = 255;

export interface Hls { hue: number; lum: number; sat: number }

/** From 0xBBGGRR */
export function toHls(color: number): Hls {
  const [r, g, b] = [color & 0xFF, (color >> 8) & 0xFF, (color >> 16) & 0xFF];
  const most = Math.max(r, g, b), least = Math.min(r, g, b), sum = most + least, range = most - least;
  const lum = Math.round(sum * HLS_MAX / (2 * RGB_MAX));
  if (!range) return { hue: HLS_MAX * 2 / 3, lum, sat: 0 };
  const sat = Math.round(range * HLS_MAX / (sum <= RGB_MAX ? sum : 2 * RGB_MAX - sum));
  const sixth = most === r ? (g - b) / range : most === g ? 2 + (b - r) / range : 4 + (r - g) / range;
  return { hue: Math.round(((sixth + 6) % 6) * HLS_MAX / 6) % HLS_MAX, lum, sat };
}

/** To 0xBBGGRR */
export function fromHls({ hue, lum, sat }: Hls): number {
  const l = lum / HLS_MAX, s = sat / HLS_MAX, high = l <= 0.5 ? l * (1 + s) : l + s - l * s, low = 2 * l - high;
  const part = (turn: number): number => {
    const sixth = ((hue / HLS_MAX + turn + 1) % 1) * 6;
    const level = sixth < 1 ? low + (high - low) * sixth : sixth < 3 ? high : sixth < 4 ? low + (high - low) * (4 - sixth) : low;
    return Math.round(level * RGB_MAX);
  };
  return part(1 / 3) | (part(0) << 8) | (part(-1 / 3) << 16);
}
