/** glRenderMode: what would have been drawn, as names (GL_SELECT) or as vertices (GL_FEEDBACK) */
import * as GL from './constants';
import { eyeNormal, litColor, textureCoordinates } from './lighting';
import { transform } from './matrix';
import { COLOR, NORMAL, TEXCOORD } from './pipeline';
import type { GLState, RasterPosition } from './state';

interface Corner { clip: number[]; eye: number[]; color: number[]; texCoord: number[] }
interface Buffer { address: number; size: number; values: number[] }
const MAX_DEPTH = 0xFFFFFFFF;
/** What a vertex holds besides x and y, for each type of glFeedbackBuffer */
const HOLDS: Record<number, { z: boolean; w: boolean; color: boolean; texture: boolean }> = {
  [GL.FEEDBACK_2D]: { z: false, w: false, color: false, texture: false }, [GL.FEEDBACK_3D]: { z: true, w: false, color: false, texture: false },
  [GL.FEEDBACK_3D_COLOR]: { z: true, w: false, color: true, texture: false }, [GL.FEEDBACK_3D_COLOR_TEXTURE]: { z: true, w: false, color: true, texture: true },
  [GL.FEEDBACK_4D_COLOR_TEXTURE]: { z: true, w: true, color: true, texture: true },
};

/** Distances from the sides of the view volume and the planes of glClipPlane: inside all are positive */
function distances(state: GLState, { clip: [x, y, z, w], eye }: Corner): number[] {
  const planes = state.attributes.transform.clipPlanes.filter((_, i) => state.caps.has(GL.CLIP_PLANE0 + i));
  return [w + x, w - x, w + y, w - y, w + z, w - z, ...planes.map(plane => plane.reduce((sum, factor, i) => sum + factor * eye[i], 0))];
}
const between = (a: number[], b: number[], t: number): number[] => a.map((value, i) => value + (b[i] - value) * t);
const meet = (a: Corner, b: Corner, t: number): Corner => ({ clip: between(a.clip, b.clip, t), eye: between(a.eye, b.eye, t), color: between(a.color, b.color, t), texCoord: between(a.texCoord, b.texCoord, t) });

export class Hits {
  selection: Buffer & { hits: number; min: number; max: number; hit: boolean } = { address: 0, size: 0, values: [], hits: 0, min: 1, max: 0, hit: false };
  feedback: Buffer & { type: number } = { address: 0, size: 0, values: [], type: GL.FEEDBACK_2D };

  constructor(private state: GLState) {}

  private corner(vertex: Float32Array, back: boolean): Corner {
    const { state } = this, object = [...vertex.subarray(0, 4)], eye = transform(state.modelview.top, object), n = eyeNormal(state, vertex.subarray(NORMAL, NORMAL + 3));
    const wanted = state.renderMode === GL.FEEDBACK;
    return {
      clip: transform(state.projection.top, eye), eye, color: wanted ? litColor(state, eye, n, [...vertex.subarray(COLOR, COLOR + 4)], back) : [],
      texCoord: wanted ? textureCoordinates(state, 0, object, eye, n, [...vertex.subarray(TEXCOORD, TEXCOORD + 4)]) : [],
    };
  }
  /** Where a corner is in the window; the fourth value is w */
  private window({ clip: [x, y, z, w] }: Corner): number[] {
    const { x: left, y: bottom, width, height, near, far } = this.state.attributes.viewport;
    return [left + (x / w + 1) * width / 2, bottom + (y / w + 1) * height / 2, near + (z / w + 1) * (far - near) / 2, w];
  }

  point(vertex: Float32Array): void {
    const corner = this.corner(vertex, false);
    if (distances(this.state, corner).every(d => d >= 0)) this.emit(GL.POINT_TOKEN, [corner]);
  }
  line(from: Float32Array, to: Float32Array, first: boolean): void {
    let a = this.corner(from, false), b = this.corner(to, false);
    if (this.state.attributes.lighting.shadeModel === GL.FLAT) a.color = b.color;
    for (let side = 0; side < distances(this.state, a).length; side++) {
      const [da, db] = [a, b].map(corner => distances(this.state, corner)[side]);
      if (da < 0 && db < 0) return;
      if (da < 0) a = meet(a, b, da / (da - db)); else if (db < 0) b = meet(a, b, da / (da - db));
    }
    this.emit(first ? GL.LINE_RESET_TOKEN : GL.LINE_TOKEN, [a, b]);
  }
  polygon(vertices: Float32Array[], front: boolean): void {
    const back = !front && this.state.attributes.lighting.twoSide;
    let corners = vertices.map(vertex => this.corner(vertex, back));
    for (let side = 0, sides = distances(this.state, corners[0]).length; side < sides; side++) {
      const d = corners.map(corner => distances(this.state, corner)[side]);
      corners = corners.flatMap((corner, i) => {
        const next = (i + 1) % d.length, crossing = d[i] < 0 !== d[next] < 0 ? [meet(corner, corners[next], d[i] / (d[i] - d[next]))] : [];
        return d[i] >= 0 ? [corner, ...crossing] : crossing;
      });
      if (!corners.length) return;
    }
    this.emit(GL.POLYGON_TOKEN, corners);
  }
  /** glBitmap, glDrawPixels and glCopyPixels */
  raster(token: number, { valid, window: [x, y, z, w], color, texCoord }: RasterPosition): void {
    if (valid) this.record(token, [{ window: [x, y, z, w], color, texCoord }]);
  }

  private emit(token: number, corners: Corner[]): void {
    this.record(token, corners.map(corner => ({ window: this.window(corner), color: corner.color, texCoord: corner.texCoord })));
  }
  private record(token: number, corners: { window: number[]; color: number[]; texCoord: number[] }[]): void {
    const { selection, feedback } = this;
    if (this.state.renderMode === GL.SELECT) {
      selection.hit = true;
      for (const { window: [, , z] } of corners) { selection.min = Math.min(selection.min, z); selection.max = Math.max(selection.max, z); }
      return;
    }
    feedback.values.push(token);
    if (token === GL.POLYGON_TOKEN) feedback.values.push(corners.length);
    const holds = HOLDS[feedback.type];
    for (const { window: [x, y, z, w], color, texCoord } of corners) {
      feedback.values.push(x, y, ...(holds.z ? [z] : []), ...(holds.w ? [w] : []), ...(holds.color ? color : []), ...(holds.texture ? texCoord : []));
    }
  }
  passThrough(value: number): void { if (this.state.renderMode === GL.FEEDBACK) this.feedback.values.push(GL.PASS_THROUGH_TOKEN, value); }

  /** Before the name stack changes: write down what was hit with the names that are there */
  closeHit(): void {
    const { selection } = this;
    if (!selection.hit) return;
    const depth = (z: number): number => Math.round(Math.min(1, Math.max(0, z)) * MAX_DEPTH);
    selection.values.push(this.state.names.length, depth(selection.min), depth(selection.max), ...this.state.names);
    selection.hits++;
    Object.assign(selection, { hit: false, min: 1, max: 0 });
  }

  /** Change the mode. `store` puts values into the program's memory; the answer belongs to the mode that ends, -1 when its buffer was too small */
  setMode(mode: number, store: (address: number, values: number[], integers: boolean) => void): number {
    const { selection, feedback, state } = this;
    let answer = 0;
    if (state.renderMode === GL.SELECT) {
      this.closeHit();
      answer = selection.values.length > selection.size ? -1 : selection.hits;
      store(selection.address, selection.values.slice(0, selection.size), true);
    } else if (state.renderMode === GL.FEEDBACK) {
      answer = feedback.values.length > feedback.size ? -1 : feedback.values.length;
      store(feedback.address, feedback.values.slice(0, feedback.size), false);
    }
    Object.assign(selection, { values: [], hits: 0, hit: false, min: 1, max: 0 });
    feedback.values = [];
    state.names = [];
    state.renderMode = mode;
    return answer;
  }
}
