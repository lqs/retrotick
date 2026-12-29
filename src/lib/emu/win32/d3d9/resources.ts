import type { Emulator } from '../../emulator';
import { D3DLOCK_DISCARD, D3DLOCK_READONLY, D3DPOOL, D3DUSAGE_AUTOGENMIPMAP, D3DUSAGE_DEPTHSTENCIL, D3DUSAGE_RENDERTARGET } from './constants';
import { decodeBlocks, FORMATS, pitchOf, rowsOf, withoutPadding, type Format } from './formats';

export type GL = WebGL2RenderingContext;

const SMALLEST_BLOCK = 4096;

/** Guest memory for locked resources; the heap cannot take memory back, so it is kept for the next one */
export class GuestPool {
  private readonly free = new Map<number, number[]>();
  constructor(private readonly emu: Emulator) {}

  private sizeClass(size: number): number { return Math.max(SMALLEST_BLOCK, 2 ** Math.ceil(Math.log2(Math.max(1, size)))); }
  take(size: number): number {
    const block = this.sizeClass(size);
    return this.free.get(block)?.pop() ?? this.emu.allocHeap(block);
  }
  give(address: number, size: number): void {
    const block = this.sizeClass(size), list = this.free.get(block);
    if (list) list.push(address); else this.free.set(block, [address]);
  }
}

/** What all objects have: an address, the references of the program, and those of the device itself */
export interface Counted { address: number; references: number; holds: number }

export type TextureKind = '2d' | 'cube' | 'volume';

interface Lock { address: number; size: number; firstRow: number; rows: number; flags: number }

/** One picture of a texture: a mipmap of a face */
export interface Level {
  width: number; height: number; depth: number;
  /** Its contents in the format of the texture, once the program has written any */
  data: Uint8Array | null;
  /** Lines not given to WebGL yet */
  dirty: [first: number, end: number] | null;
  lock: Lock | null;
}

export interface TextureDescription {
  kind: TextureKind; format: number; usage: number; pool: number;
  width: number; height: number; depth: number; levels: number;
}

const FACES = 6;
const fullChain = (width: number, height: number, depth: number): number => 1 + Math.floor(Math.log2(Math.max(width, height, depth, 1)));

/** A texture; surfaces that stand alone are textures with one level */
export class Texture implements Counted {
  address = 0;
  references = 1;
  holds = 0;
  readonly levels: Level[] = [];
  readonly levelCount: number;
  readonly faces: number;
  readonly format: Format;
  readonly surfaces = new Map<number, Surface>();
  gl: WebGLTexture | null = null;
  /** Depth buffers by their size */
  readonly renderbuffers = new Map<string, WebGLRenderbuffer>();
  private storedAs: Format['internal'] = 'RGBA8';

  constructor(readonly description: TextureDescription, readonly standalone = false) {
    const { kind, format, width, height, depth, levels, usage } = description;
    this.format = FORMATS[format] ?? FORMATS[21];
    this.faces = kind === 'cube' ? FACES : 1;
    this.levelCount = usage & D3DUSAGE_AUTOGENMIPMAP ? 1 : levels || fullChain(width, height, depth);
    for (let face = 0; face < this.faces; face++) {
      for (let level = 0; level < this.levelCount; level++) {
        this.levels.push({
          width: Math.max(1, width >> level), height: Math.max(1, height >> level), depth: Math.max(1, depth >> level),
          data: null, dirty: null, lock: null,
        });
      }
    }
  }

  get isTarget(): boolean { return (this.description.usage & D3DUSAGE_RENDERTARGET) !== 0; }
  get isDepth(): boolean { return (this.description.usage & D3DUSAGE_DEPTHSTENCIL) !== 0; }
  get onlyInMemory(): boolean { return this.description.pool >= D3DPOOL.systemMemory; }
  level(face: number, level: number): Level | undefined { return level < this.levelCount ? this.levels[face * this.levelCount + level] : undefined; }

  target(gl: GL): number {
    const { kind } = this.description;
    return kind === 'cube' ? gl.TEXTURE_CUBE_MAP : kind === 'volume' ? gl.TEXTURE_3D : gl.TEXTURE_2D;
  }

  /** The WebGL texture with all that the program has written; it is left bound to the active unit */
  bind(gl: GL, extension: WEBGL_compressed_texture_s3tc | null): WebGLTexture {
    const target = this.target(gl);
    if (!this.gl) {
      this.gl = gl.createTexture()!;
      gl.bindTexture(target, this.gl);
      this.allocate(gl, extension);
    } else gl.bindTexture(target, this.gl);
    if (this.changed) this.upload(gl, extension);
    return this.gl;
  }
  changed = false;
  /** Drawn to since its contents were last read back */
  rendered = false;

  private allocate(gl: GL, extension: WEBGL_compressed_texture_s3tc | null): void {
    const { width, height, depth, kind, usage } = this.description, { internal } = this.format;
    const isBlock = internal === 'DXT1' || internal === 'DXT3' || internal === 'DXT5';
    this.storedAs = isBlock && (!extension || kind === 'volume') ? 'RGBA8' : internal;
    const levels = usage & D3DUSAGE_AUTOGENMIPMAP ? fullChain(width, height, depth) : this.levelCount;
    const format = this.internalFormat(gl, extension);
    if (kind === 'volume') gl.texStorage3D(gl.TEXTURE_3D, levels, format, width, height, depth);
    else gl.texStorage2D(this.target(gl), levels, format, width, height);
  }

  internalFormat(gl: GL, extension: WEBGL_compressed_texture_s3tc | null): number {
    switch (this.storedAs) {
      case 'DXT1': return extension!.COMPRESSED_RGBA_S3TC_DXT1_EXT;
      case 'DXT3': return extension!.COMPRESSED_RGBA_S3TC_DXT3_EXT;
      case 'DXT5': return extension!.COMPRESSED_RGBA_S3TC_DXT5_EXT;
    }
    return gl[this.storedAs];
  }

  private upload(gl: GL, extension: WEBGL_compressed_texture_s3tc | null): void {
    this.changed = false;
    const { kind, usage } = this.description, { format } = this;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.levels.forEach((level, i) => {
      if (!level.dirty || !level.data) return;
      const { width, height, depth } = level, pitch = pitchOf(format, width), n = i % this.levelCount;
      const [first, end] = kind === 'volume' ? [0, rowsOf(format, height) * depth] : level.dirty;
      level.dirty = null;
      const rows = end - first, y = first * format.block, h = kind === 'volume' ? height : Math.min(height - y, rows * format.block);
      const pixels = withoutPadding(format, width, rows, level.data.subarray(first * pitch, end * pitch));
      const target = kind === 'cube' ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + Math.floor(i / this.levelCount) : gl.TEXTURE_2D;
      if (format.block === 4 && this.storedAs !== 'RGBA8') {
        gl.compressedTexSubImage2D(target, n, 0, y, width, h, this.internalFormat(gl, extension), pixels);
        return;
      }
      const values = format.block === 4 ? this.decode(level, pixels, h) : format.convert ? format.convert(aligned(pixels)) : pixels;
      const type = values instanceof Float32Array ? gl.FLOAT : values instanceof Int8Array ? gl.BYTE : gl.UNSIGNED_BYTE;
      if (kind === 'volume') gl.texSubImage3D(gl.TEXTURE_3D, n, 0, 0, 0, width, height, depth, gl.RGBA, type, values);
      else gl.texSubImage2D(target, n, 0, y, width, h, gl.RGBA, type, values);
    });
    if (usage & D3DUSAGE_AUTOGENMIPMAP) gl.generateMipmap(this.target(gl));
  }

  private decode({ width, depth }: Level, blocks: Uint8Array, height: number): Uint8Array {
    const kind = this.format.internal as 'DXT1', out = new Uint8Array(width * height * depth * 4), slice = blocks.length / depth;
    for (let z = 0; z < depth; z++) out.set(decodeBlocks(kind, width, height, blocks.subarray(z * slice, (z + 1) * slice)), z * width * height * 4);
    return out;
  }

  dispose(gl: GL): void {
    if (this.gl) gl.deleteTexture(this.gl);
    for (const buffer of this.renderbuffers.values()) gl.deleteRenderbuffer(buffer);
    this.renderbuffers.clear();
    this.gl = null;
  }

  /** Bytes from one line to the next, and from one slice to the next */
  pitches(level: Level): [row: number, slice: number] {
    const row = pitchOf(this.format, level.width);
    return [row, row * rowsOf(this.format, level.height)];
  }

  contents(level: Level): Uint8Array {
    const [, slice] = this.pitches(level);
    return level.data ??= new Uint8Array(slice * level.depth);
  }

  markDirty(level: Level, first = 0, end = rowsOf(this.format, level.height) * level.depth): void {
    level.dirty = level.dirty ? [Math.min(level.dirty[0], first), Math.max(level.dirty[1], end)] : [first, end];
    this.changed = true;
  }

  /** Lend a level to the program; returns the address of the first pixel asked for */
  lock(emu: Emulator, pool: GuestPool, level: Level, flags: number, box: { left: number; top: number; bottom: number; front: number }): number | null {
    if (level.lock) return null;
    const { block, bytes } = this.format, [row, slice] = this.pitches(level);
    const whole = level.depth > 1, firstRow = whole ? 0 : Math.floor(box.top / block);
    const rows = whole ? slice / row * level.depth : Math.max(1, Math.ceil(Math.min(box.bottom, level.height) / block) - firstRow);
    const size = rows * row, address = pool.take(size);
    if (level.data && !(flags & D3DLOCK_DISCARD)) emu.memory.copyFrom(address, level.data.subarray(firstRow * row, firstRow * row + size));
    level.lock = { address, size, firstRow, rows, flags };
    return address + (whole ? box.front * slice + Math.floor(box.top / block) * row : 0) + Math.floor(box.left / block) * bytes;
  }

  unlock(emu: Emulator, pool: GuestPool, level: Level): void {
    const { lock } = level;
    if (!lock) return;
    level.lock = null;
    if (!(lock.flags & D3DLOCK_READONLY)) {
      const [row] = this.pitches(level);
      this.contents(level).set(emu.memory.slice(lock.address, lock.size), lock.firstRow * row);
      this.markDirty(level, lock.firstRow, lock.firstRow + lock.rows);
    }
    pool.give(lock.address, lock.size);
  }
}

const aligned = (bytes: Uint8Array): Uint8Array => (bytes.byteOffset & 15 ? bytes.slice() : bytes);

/** A picture that can be drawn to or locked: a level of a texture */
export class Surface implements Counted {
  address = 0;
  references = 0;
  holds = 0;
  constructor(readonly texture: Texture, readonly face: number, readonly index: number) {}
  get level(): Level { return this.texture.level(this.face, this.index)!; }
}

/** Vertices or indices. The program always writes to the same memory, from where changes are copied. */
export class GpuBuffer implements Counted {
  address = 0;
  references = 1;
  holds = 0;
  readonly memory: number;
  private gl: WebGLBuffer | null = null;
  private dirty: [number, number] | null = null;
  private replaced = false;
  private locks: [first: number, end: number, flags: number][] = [];

  constructor(private readonly pool: GuestPool, readonly size: number, readonly usage: number, readonly format: number, readonly memoryPool: number, readonly isIndex: boolean) {
    this.memory = pool.take(size);
  }

  lock(offset: number, size: number, flags: number): number {
    if (flags & D3DLOCK_DISCARD) this.replaced = true;
    this.locks.push([offset, size ? Math.min(this.size, offset + size) : this.size, flags]);
    return this.memory + offset;
  }

  unlock(): void {
    const [first, end, flags] = this.locks.pop() ?? [0, 0, D3DLOCK_READONLY];
    if (flags & D3DLOCK_READONLY) return;
    this.dirty = this.dirty ? [Math.min(this.dirty[0], first), Math.max(this.dirty[1], end)] : [first, end];
  }

  /** Bind the buffer after copying what has changed */
  bind(gl: GL, emu: Emulator): WebGLBuffer {
    const target = this.isIndex ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
    const isNew = !this.gl;
    this.gl ??= gl.createBuffer()!;
    gl.bindBuffer(target, this.gl);
    // A new store spares the wait for drawings that still use the old one
    if (isNew || (this.replaced && this.dirty)) gl.bufferData(target, this.size, gl.DYNAMIC_DRAW);
    if (this.dirty) {
      const [first, end] = this.dirty;
      gl.bufferSubData(target, first, emu.memory.slice(this.memory + first, end - first));
    }
    this.dirty = null;
    this.replaced = false;
    return this.gl;
  }

  dispose(gl: GL): void {
    if (this.gl) gl.deleteBuffer(this.gl);
    this.gl = null;
    this.pool.give(this.memory, this.size);
  }
}
