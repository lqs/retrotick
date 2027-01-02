// Matrix helpers (column-major 4x4)
export function mat4Identity(): Float32Array {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const r = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      r[j * 4 + i] = a[i] * b[j * 4] + a[4 + i] * b[j * 4 + 1] + a[8 + i] * b[j * 4 + 2] + a[12 + i] * b[j * 4 + 3];
    }
  }
  return r;
}

export function mat4Translate(m: Float32Array, x: number, y: number, z: number): Float32Array {
  const t = mat4Identity();
  t[12] = x; t[13] = y; t[14] = z;
  return mat4Multiply(m, t);
}

export function mat4Scale(m: Float32Array, x: number, y: number, z: number): Float32Array {
  const s = mat4Identity();
  s[0] = x; s[5] = y; s[10] = z;
  return mat4Multiply(m, s);
}

export function mat4Rotate(m: Float32Array, angleDeg: number, ax: number, ay: number, az: number): Float32Array {
  const len = Math.sqrt(ax * ax + ay * ay + az * az);
  if (len < 1e-10) return m;
  ax /= len; ay /= len; az /= len;
  const rad = angleDeg * Math.PI / 180;
  const c = Math.cos(rad), s = Math.sin(rad), t = 1 - c;
  const r = mat4Identity();
  r[0] = t * ax * ax + c;      r[4] = t * ax * ay - s * az;  r[8]  = t * ax * az + s * ay;
  r[1] = t * ax * ay + s * az; r[5] = t * ay * ay + c;       r[9]  = t * ay * az - s * ax;
  r[2] = t * ax * az - s * ay; r[6] = t * ay * az + s * ax;  r[10] = t * az * az + c;
  return mat4Multiply(m, r);
}

export function mat4Perspective(fovDeg: number, aspect: number, zNear: number, zFar: number): Float32Array {
  const f = 1.0 / Math.tan(fovDeg * Math.PI / 360);
  const nf = 1 / (zNear - zFar);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (zFar + zNear) * nf;
  m[11] = -1;
  m[14] = 2 * zFar * zNear * nf;
  return m;
}

export function mat4Ortho(left: number, right: number, bottom: number, top: number, zNear: number, zFar: number): Float32Array {
  const m = new Float32Array(16);
  const rl = 1 / (right - left), tb = 1 / (top - bottom), fn = 1 / (zFar - zNear);
  m[0] = 2 * rl; m[5] = 2 * tb; m[10] = -2 * fn;
  m[12] = -(right + left) * rl; m[13] = -(top + bottom) * tb; m[14] = -(zFar + zNear) * fn; m[15] = 1;
  return m;
}

export function mat4Frustum(left: number, right: number, bottom: number, top: number, zNear: number, zFar: number): Float32Array {
  const m = new Float32Array(16);
  const rl = 1 / (right - left), tb = 1 / (top - bottom), fn = 1 / (zFar - zNear);
  m[0] = 2 * zNear * rl; m[5] = 2 * zNear * tb;
  m[8] = (right + left) * rl; m[9] = (top + bottom) * tb; m[10] = -(zFar + zNear) * fn; m[11] = -1;
  m[14] = -2 * zFar * zNear * fn;
  return m;
}

export function mat4LookAt(eyeX: number, eyeY: number, eyeZ: number,
                    centerX: number, centerY: number, centerZ: number,
                    upX: number, upY: number, upZ: number): Float32Array {
  let fx = centerX - eyeX, fy = centerY - eyeY, fz = centerZ - eyeZ;
  let fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
  if (fl > 0) { fx /= fl; fy /= fl; fz /= fl; }
  // s = f × up
  let sx = fy * upZ - fz * upY, sy = fz * upX - fx * upZ, sz = fx * upY - fy * upX;
  let sl = Math.sqrt(sx * sx + sy * sy + sz * sz);
  if (sl > 0) { sx /= sl; sy /= sl; sz /= sl; }
  // u = s × f
  const ux = sy * fz - sz * fy, uy = sz * fx - sx * fz, uz = sx * fy - sy * fx;
  const m = mat4Identity();
  m[0] = sx;  m[4] = sy;  m[8]  = sz;
  m[1] = ux;  m[5] = uy;  m[9]  = uz;
  m[2] = -fx; m[6] = -fy; m[10] = -fz;
  m[12] = -(sx * eyeX + sy * eyeY + sz * eyeZ);
  m[13] = -(ux * eyeX + uy * eyeY + uz * eyeZ);
  m[14] = (fx * eyeX + fy * eyeY + fz * eyeZ);
  m[15] = 1;
  return m;
}

const _normalMat = new Float32Array(9);
export function mat3NormalFromMat4(m: Float32Array): Float32Array {
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];
  const det = a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20);
  const id = det !== 0 ? 1 / det : 0;
  const n = _normalMat;
  n[0] = (a11 * a22 - a21 * a12) * id;
  n[1] = (a20 * a12 - a10 * a22) * id;
  n[2] = (a10 * a21 - a20 * a11) * id;
  n[3] = (a21 * a02 - a01 * a22) * id;
  n[4] = (a00 * a22 - a20 * a02) * id;
  n[5] = (a20 * a01 - a00 * a21) * id;
  n[6] = (a01 * a12 - a11 * a02) * id;
  n[7] = (a10 * a02 - a00 * a12) * id;
  n[8] = (a00 * a11 - a10 * a01) * id;
  return n;
}

// Bernstein polynomial for Bezier evaluation
export function bernstein(i: number, n: number, t: number): number {
  return binomial(n, i) * Math.pow(t, i) * Math.pow(1 - t, n - i);
}

export function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = r * (n - i) / (i + 1);
  return r;
}

/** `m` times a column vector */
export function transform(m: ArrayLike<number>, [x, y, z, w]: ArrayLike<number> & Iterable<number>): [number, number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w, m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w, m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}

/** A plane times `m`, as a row vector */
export function transformPlane([a, b, c, d]: number[], m: ArrayLike<number>): number[] {
  return [0, 4, 8, 12].map(at => a * m[at] + b * m[at + 1] + c * m[at + 2] + d * m[at + 3]);
}

/** Null when there is none */
export function mat4Inverse(m: ArrayLike<number>): Float64Array | null {
  const a = Array.from({ length: 4 }, (_, row) => [...[0, 1, 2, 3].map(col => m[col * 4 + row]), ...[0, 1, 2, 3].map(col => (col === row ? 1 : 0))]);
  for (let i = 0; i < 4; i++) {
    let pivot = i;
    for (let row = i + 1; row < 4; row++) if (Math.abs(a[row][i]) > Math.abs(a[pivot][i])) pivot = row;
    if (!a[pivot][i]) return null;
    [a[i], a[pivot]] = [a[pivot], a[i]];
    const scale = 1 / a[i][i];
    for (let col = 0; col < 8; col++) a[i][col] *= scale;
    for (let row = 0; row < 4; row++) {
      const factor = a[row][i];
      if (row !== i && factor) for (let col = 0; col < 8; col++) a[row][col] -= factor * a[i][col];
    }
  }
  return Float64Array.from({ length: 16 }, (_, i) => a[i & 3][4 + (i >> 2)]);
}
