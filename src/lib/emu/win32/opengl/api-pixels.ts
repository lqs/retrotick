/** Functions of OPENGL32.DLL for textures and pictures */
import { getters, parameters } from './api-state';
import * as GL from './constants';
import type { GLContext } from './context';
import { GLObjects, baseFormat, levelColors } from './objects';
import { layoutOf, transferredColors, writePixels } from './pixels';
import type { Registrar, ValueType } from './registrar';
import type { PixelStore } from './state';
import type { Picture } from './textures';

const MAX_PIXEL_MAP = 256;
const COLOR_TABLE_FORMAT = 0x80D8, COLOR_TABLE_WIDTH = 0x80D9, COLOR_TABLE_RED_SIZE = 0x80DA, COLOR_TABLE_INTENSITY_SIZE = 0x80DF;

function registerTextures(gl: Registrar): void {
  /** A picture in the program's memory, as it is now */
  const picture = ({ state: { unpack } }: GLContext, width: number, height: number, format: number, type: number, address: number): Picture => {
    const layout = width >= 0 && height >= 0 && address ? layoutOf(unpack, width, height, format, type) : null;
    return { width, height, format, type, data: layout && gl.emu.memory.slice(address, layout.size), store: { ...unpack } };
  };
  const at1D = { prepare: (c: GLContext, [target, level, internal, width, border, format, type, address]: number[]) => [target, level, internal, border, picture(c, width, 1, format, type, address)] };
  const image = (c: GLContext, target: number, level: number, internal: number, border: number, from: Picture): void => c.fail(c.textures.image(target, level, internal, border, from));
  gl.command('glTexImage1D', 'uiiiiuuu', image, at1D);
  gl.command('glTexImage2D', 'uiiiiiuuu', image, { prepare: (c, [target, level, internal, width, height, border, format, type, address]) => [target, level, internal, border, picture(c, width, height, format, type, address)] });
  const subImage = (c: GLContext, target: number, level: number, x: number, y: number, from: Picture): void => c.fail(c.textures.subImage(target, level, x, y, from));
  gl.command('glTexSubImage1D', 'uiiiuuu', subImage, { prepare: (c, [target, level, x, width, format, type, address]) => [target, level, x, 0, picture(c, width, 1, format, type, address)] });
  gl.command('glTexSubImage2D', 'uiiiiiuuu', subImage, { prepare: (c, [target, level, x, y, width, height, format, type, address]) => [target, level, x, y, picture(c, width, height, format, type, address)] });
  gl.command('glCopyTexImage1D', 'uiuiiii', (c: GLContext, target: number, level: number, internal: number, x: number, y: number, width: number, border: number) => c.fail(c.textures.copyImage(target, level, internal, x, y, width, 1, border)));
  gl.command('glCopyTexImage2D', 'uiuiiiii', (c: GLContext, target: number, level: number, internal: number, x: number, y: number, width: number, height: number, border: number) => c.fail(c.textures.copyImage(target, level, internal, x, y, width, height, border)));
  gl.command('glCopyTexSubImage1D', 'uiiiii', (c: GLContext, target: number, level: number, toX: number, x: number, y: number, width: number) => c.fail(c.textures.copySubImage(target, level, toX, 0, x, y, width, 1)));
  gl.command('glCopyTexSubImage2D', 'uiiiiiii', (c: GLContext, target: number, level: number, toX: number, toY: number, x: number, y: number, width: number, height: number) => c.fail(c.textures.copySubImage(target, level, toX, toY, x, y, width, height)));

  const names = (n: number, address: number): number[] => gl.readAll(address, 'ui', Math.max(0, n));
  gl.command('glBindTexture', 'uu', (c: GLContext, target: number, name: number) => c.fail(c.textures.bind(target, name)));
  const generated = new WeakMap<GLObjects, number>();
  gl.direct('glGenTextures', 'iu', (c, n, address) => {
    if (n < 0) { c.fail(GL.INVALID_VALUE); return; }
    // Names that were given out are not used yet: each is given out once
    const { objects } = c.state, made: number[] = [];
    for (let name = (generated.get(objects) ?? 0) + 1; made.length < n; name++) if (!objects.textures.has(name)) { made.push(name); generated.set(objects, name); }
    gl.write(address, 'ui', made);
  });
  gl.direct('glDeleteTextures', 'iu', (c, n, address) => { if (n < 0) c.fail(GL.INVALID_VALUE); else c.textures.delete(names(n, address)); });
  gl.direct('glIsTexture', 'u', (c, name) => Number(name !== 0 && c.state.objects.textures.has(name)));
  gl.direct('glAreTexturesResident', 'iuu', (c, n, address) => {
    const known = names(n, address).every(name => name && c.state.objects.textures.has(name));
    if (!known) c.fail(GL.INVALID_VALUE);
    return Number(known);
  });
  gl.command('glPrioritizeTextures', 'iuu', (c: GLContext, textures: number[], priorities: number[]) => {
    textures.forEach((name, i) => { const texture = name ? c.state.objects.textures.get(name) : null; if (texture) texture.params.priority = Math.min(1, Math.max(0, priorities[i])); });
  }, { prepare: (_, [n, from, priorities]) => [names(n, from), gl.readAll(priorities, 'f', Math.max(0, n))] });

  parameters(gl, 'glTexParameter', 1, ['f', 'i'], (c, [target], name, values) => c.fail(c.textures.parameter(target, name, values)));
  getters(gl, 'glGetTexParameter', 1, ['f', 'i'], (c, [target, name]) => c.textures.getParameter(target, name));
  getters(gl, 'glGetTexLevelParameter', 2, ['f', 'i'], (c, [target, level, name]) => c.textures.getLevelParameter(target, level, name));
  parameters(gl, 'glTexEnv', 1, ['f', 'i'], (c, [target], name, values) => c.fail(c.textures.environment(target, name, values)));
  getters(gl, 'glGetTexEnv', 1, ['f', 'i'], (c, [, name]) => c.textures.getEnvironment(name));
  parameters(gl, 'glTexGen', 1, ['f', 'i', 'd'], (c, [coordinate], name, values) => c.texGen(coordinate, name, values));
  getters(gl, 'glGetTexGen', 1, ['f', 'i', 'd'], (c, [coordinate, name]) => {
    const gen = c.textures.unit.gen[coordinate - GL.S];
    return gen && (name === GL.TEXTURE_GEN_MODE ? [gen.mode] : name === GL.OBJECT_PLANE ? gen.object : name === GL.EYE_PLANE ? gen.eye : null);
  });
  gl.direct('glGetTexImage', 'uiuuu', (c, target, level, format, type, address) => {
    const texture = c.textures.at(target), at = texture?.levels.get(level), { pack, attributes: { pixelMode }, pixelMaps } = c.state;
    if (!texture) { c.fail(GL.INVALID_ENUM); return; }
    const size = at && layoutOf(pack, at.width, at.height, format, type)?.size;
    if (!at || !size || !address) return;
    const out = gl.emu.memory.slice(address, size), base = baseFormat(at.internalFormat);
    if (at.indices && format === GL.COLOR_INDEX) { writePixels(out, pack, at.width, at.height, format, type, Float32Array.from(at.indices)); gl.emu.memory.copyFrom(address, out); return; }
    const colors = Uint8Array.from(levelColors({ ...at, border: 0 }, texture.palette).colors);
    // Luminance and intensity come back as red alone
    if (base !== GL.RGB && base !== GL.RGBA && base !== GL.COLOR_INDEX) for (let i = 0; i < colors.length; i += 4) { colors[i + 1] = colors[i + 2] = 0; if (base === GL.INTENSITY) colors[i + 3] = 255; }
    writePixels(out, pack, at.width, at.height, format, type, transferredColors(colors, pixelMode, pixelMaps));
    gl.emu.memory.copyFrom(address, out);
  });

  for (const [name, first] of [['glActiveTextureARB', GL.TEXTURE0], ['glSelectTextureSGIS', GL.TEXTURE0_SGIS]] as const) {
    gl.command(name, 'u', (c: GLContext, unit: number) => { const { texture } = c.state.attributes; if (unit - first in texture.units) texture.active = unit - first; else c.fail(GL.INVALID_ENUM); }, { extension: true });
  }

  gl.command('glColorTableEXT', 'uuiuuu', (c: GLContext, target: number, internal: number, from: Picture) => c.fail(c.textures.colorTable(target, internal, -1, from)),
    { extension: true, prepare: (c, [target, internal, width, format, type, address]) => [target, internal, picture(c, width, 1, format, type, address)] });
  gl.command('glColorSubTableEXT', 'uiiuuu', (c: GLContext, target: number, start: number, from: Picture) => c.fail(c.textures.colorTable(target, 0, Math.max(0, start), from)),
    { extension: true, prepare: (c, [target, start, count, format, type, address]) => [target, start, picture(c, count, 1, format, type, address)] });
  gl.direct('glGetColorTableEXT', 'uuuu', (c, target, format, type, address) => {
    const palette = c.textures.paletteOf(target), width = (palette?.colors.length ?? 0) / 4, size = layoutOf(c.state.pack, width, 1, format, type)?.size;
    if (!palette || !size) { c.fail(GL.INVALID_ENUM); return; }
    const out = gl.emu.memory.slice(address, size);
    writePixels(out, c.state.pack, width, 1, format, type, Float32Array.from(palette.colors, value => value / 255));
    gl.emu.memory.copyFrom(address, out);
  }, { extension: true });
  for (const type of ['f', 'i'] as const) {
    gl.direct(`glGetColorTableParameter${type}vEXT`, 'uuu', (c, target, name, address) => {
      const palette = c.textures.paletteOf(target), value = name === COLOR_TABLE_FORMAT ? palette?.internalFormat ?? GL.RGBA : name === COLOR_TABLE_WIDTH ? (palette?.colors.length ?? 0) / 4
        : name >= COLOR_TABLE_RED_SIZE && name <= COLOR_TABLE_INTENSITY_SIZE ? (name < COLOR_TABLE_RED_SIZE + 4 ? 8 : 0) : null;
      if (value === null) c.fail(GL.INVALID_ENUM); else gl.write(address, type, [value]);
    }, { extension: true });
  }
  for (const name of ['glBindTexture', 'glDeleteTextures', 'glGenTextures', 'glIsTexture', 'glAreTexturesResident', 'glPrioritizeTextures', 'glTexSubImage1D', 'glTexSubImage2D',
    'glCopyTexImage1D', 'glCopyTexImage2D', 'glCopyTexSubImage1D', 'glCopyTexSubImage2D']) gl.alias(`${name}EXT`, name);
}

function registerPictures(gl: Registrar): void {
  const { emu: { memory } } = gl;
  for (const type of ['f', 'i'] as const) {
    gl.direct(`glPixelStore${type}`, `u${type}`, (c, name, value) => {
      const names = ['swapBytes', 'lsbFirst', 'rowLength', 'skipRows', 'skipPixels', 'alignment'] as const;
      const unpack = name >= GL.UNPACK_SWAP_BYTES && name <= GL.UNPACK_ALIGNMENT, field = names[name - (unpack ? GL.UNPACK_SWAP_BYTES : GL.PACK_SWAP_BYTES)];
      if (!field) { c.fail(GL.INVALID_ENUM); return; }
      const whole = Math.round(value);
      if (whole < 0 || (field === 'alignment' && ![1, 2, 4, 8].includes(whole))) { c.fail(GL.INVALID_VALUE); return; }
      Object.assign(unpack ? c.state.unpack : c.state.pack, { [field]: field === 'swapBytes' || field === 'lsbFirst' ? whole !== 0 : whole });
    });
    gl.command(`glPixelTransfer${type}`, `u${type}`, (c: GLContext, name: number, value: number) => {
      const { pixelMode } = c.state.attributes, component = [GL.RED_SCALE, 0x0D18, 0x0D1A, GL.ALPHA_SCALE].indexOf(name & ~1);
      if (component >= 0) (name & 1 ? pixelMode.bias : pixelMode.scale)[component] = value;
      else if (name === GL.MAP_COLOR) pixelMode.mapColor = value !== 0;
      else if (name === GL.MAP_STENCIL) pixelMode.mapStencil = value !== 0;
      else if (name === GL.INDEX_SHIFT) pixelMode.indexShift = Math.round(value);
      else if (name === GL.INDEX_OFFSET) pixelMode.indexOffset = Math.round(value);
      else if (name === GL.DEPTH_SCALE) pixelMode.depthScale = value;
      else if (name === GL.DEPTH_BIAS) pixelMode.depthBias = value;
      else c.fail(GL.INVALID_ENUM);
    });
  }
  /** The first two maps give indices, the others parts of colours */
  const mapScale = (map: number, type: ValueType): number => (type === 'f' || map <= GL.PIXEL_MAP_S_TO_S ? 1 : type === 'ui' ? 0xFFFFFFFF : 0xFFFF);
  for (const [name, type] of [['fv', 'f'], ['uiv', 'ui'], ['usv', 'us']] as const) {
    gl.command(`glPixelMap${name}`, 'uiu', (c: GLContext, map: number, values: number[]) => {
      if (map < GL.PIXEL_MAP_I_TO_I || map > GL.PIXEL_MAP_R_TO_R + 3) c.fail(GL.INVALID_ENUM);
      else if (!values.length || values.length > MAX_PIXEL_MAP) c.fail(GL.INVALID_VALUE);
      else c.state.pixelMaps.set(map, values);
    }, { prepare: (_, [map, size, address]) => [map, gl.readAll(address, type, Math.min(MAX_PIXEL_MAP + 1, Math.max(0, size))).map(value => value / mapScale(map, type))] });
    gl.direct(`glGetPixelMap${name}`, 'uu', (c, map, address) => gl.write(address, type, (c.state.pixelMaps.get(map) ?? [0]).map(value => (type === 'f' ? value : Math.round(value * mapScale(map, type))))));
  }
  gl.command('glPixelZoom', 'ff', (c: GLContext, zoomX: number, zoomY: number) => c.set('pixelMode', { zoomX, zoomY }));
  gl.command('glReadBuffer', 'u', (c: GLContext, readBuffer: number) => c.set('pixelMode', { readBuffer }));
  gl.command('glDrawPixels', 'iiuuu', (c: GLContext, width: number, height: number, format: number, type: number, data: Uint8Array | null, store: PixelStore) => {
    if (width < 0 || height < 0) c.fail(GL.INVALID_VALUE); else if (!data || !c.raster.drawPixels(width, height, format, type, data, store)) c.fail(GL.INVALID_ENUM);
  }, { prepare: (c, [width, height, format, type, address]) => {
    const layout = width >= 0 && height >= 0 ? layoutOf(c.state.unpack, width, height, format, type) : null;
    return [width, height, format, type, layout && memory.slice(address, layout.size), { ...c.state.unpack }];
  } });
  gl.command('glBitmap', 'iiffffu', (c: GLContext, width: number, height: number, ...rest: [number, number, number, number, Uint8Array | null, PixelStore]) => {
    if (width < 0 || height < 0) c.fail(GL.INVALID_VALUE); else c.raster.bitmap(width, height, ...rest);
  }, { prepare: (c, [width, height, x, y, moveX, moveY, address]) => {
    const layout = width > 0 && height > 0 && address ? layoutOf(c.state.unpack, width, height, GL.COLOR_INDEX, GL.BITMAP) : null;
    return [width, height, x, y, moveX, moveY, layout && memory.slice(address, layout.size), { ...c.state.unpack }];
  } });
  gl.command('glCopyPixels', 'iiiiu', (c: GLContext, x: number, y: number, width: number, height: number, type: number) => {
    if (width < 0 || height < 0) c.fail(GL.INVALID_VALUE); else if (type < GL.COLOR || type > GL.STENCIL) c.fail(GL.INVALID_ENUM); else c.raster.copyPixels(x, y, width, height, type);
  });
  gl.command('glAccum', 'uf', (c: GLContext, operation: number, value: number) => { if (operation < GL.ACCUM || operation > GL.ADD) c.fail(GL.INVALID_ENUM); else c.raster.accumulate(operation, value); });
  gl.direct('glReadPixels', 'iiiiuuu', (c, x, y, width, height, format, type, address) => {
    const { pack } = c.state, layout = width >= 0 && height >= 0 ? layoutOf(pack, width, height, format, type) : null;
    if (width < 0 || height < 0) { c.fail(GL.INVALID_VALUE); return; }
    if (!layout) { c.fail(GL.INVALID_ENUM); return; }
    if (format === GL.COLOR_INDEX) { c.fail(GL.INVALID_OPERATION); return; }
    if (!layout.size) return;
    const out = memory.slice(address, layout.size);
    writePixels(out, pack, width, height, format, type, c.raster.read(x, y, width, height, format));
    memory.copyFrom(address, out);
  });
}

export function registerPixelFunctions(gl: Registrar): void {
  registerTextures(gl);
  registerPictures(gl);
}
