/** Games made for 320×200 or 640×400 show that in the middle of a 4:3 screen, with black above and below */
const WIDE_RATIO = 16 / 10;

/**
 * Height of what a program shows in the middle of its screen: less than the whole when it leaves the same black band
 * above and below a 16:10 picture. While that is not certain, as in a dark scene, the answer stays what it was.
 */
export class PictureHeight {
  private readonly copy = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  private height = 0;

  measure(screen: HTMLCanvasElement): number {
    const { width, height } = screen, inner = width / WIDE_RATIO, band = (height - inner) / 2;
    if (!this.copy || band <= 0 || !Number.isInteger(band)) return this.height = height;
    const { canvas } = this.copy;
    if (canvas.width !== width || canvas.height !== height) {
      Object.assign(canvas, { width, height });
      this.height = height;
    }
    this.copy.drawImage(screen, 0, 0);
    if (!this.isBlack(0, band) || !this.isBlack(height - band, band)) this.height = height;
    else if (!this.isBlack(band, 1) && !this.isBlack(height - band - 1, 1)) this.height = inner;
    return this.height;
  }

  private isBlack(top: number, rows: number): boolean {
    const { canvas } = this.copy!;
    const pixels = new Uint32Array(this.copy!.getImageData(0, top, canvas.width, rows).data.buffer);
    return pixels.every(pixel => (pixel & 0xFFFFFF) === 0);
  }
}
