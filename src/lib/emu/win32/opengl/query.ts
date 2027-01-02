/** glGet and what belongs to it */
import * as GL from './constants';
import type { GLContext } from './context';
import type { ClientArray, PixelStore } from './state';
import { MAX_TEXTURE_SIZE } from './textures';

type Value = number | boolean | readonly (number | boolean)[];
type Query = (c: GLContext) => Value;
const BIT_DEPTH = 8, DEPTH_BITS = 24, ACCUM_BITS = 16, MAX_STACK = 32, MAX_ATTRIB_STACK = 16, MAX_NAMES = 128, MAX_ORDER = 30, MAX_PIXEL_MAP = 256, MAX_NESTING = 64;
/** GL_RED_SCALE and so on; each is followed by the GL_RED_BIAS that belongs to it */
const COMPONENT_SCALES = [0x0D14, 0x0D18, 0x0D1A, 0x0D1C], MAX_VIEWPORT = 4096;
const MAX_LINE_WIDTH = 64, WIDTH_STEP = 1, SUBPIXEL_BITS = 4;

const arrayQueries = (enabled: number, pick: (c: GLContext) => ClientArray, names: (keyof ClientArray)[], first: number): [number, Query][] =>
  [[enabled, c => pick(c).enabled], ...names.map((name, i): [number, Query] => [first + i, c => pick(c)[name]])];
const storeQueries = (first: number, pick: (c: GLContext) => PixelStore): [number, Query][] =>
  (['swapBytes', 'lsbFirst', 'rowLength', 'skipRows', 'skipPixels', 'alignment'] as const).map((name, i) => [first + i, c => pick(c)[name]]);
const pixelMapQueries: [number, Query][] = Array.from({ length: 10 }, (_, i) => [0x0CB0 + i, c => c.state.pixelMaps.get(GL.PIXEL_MAP_I_TO_I + i)?.length ?? 1]);

/** Values that are colours, normals or depths: as integers they go from the lowest to the highest one */
const SCALED = new Set([0x0B00, 0x0B02, 0x0B04, 0x0B53, 0x0B66, 0x0B70, 0x0B73, 0x0B80, 0x0BC2, 0x0C22, 0x8005]);

const QUERIES = new Map<number, Query>([
  [0x0B00, c => c.state.attributes.current.color], [0x0B01, c => c.state.attributes.current.index], [0x0B02, c => c.state.attributes.current.normal],
  [0x0B03, c => c.state.attributes.current.texCoord[c.state.attributes.texture.active]], [0x0B04, c => c.state.attributes.current.raster.color], [0x0B05, () => 1],
  [0x0B06, c => c.state.attributes.current.raster.texCoord], [0x0B07, c => c.state.attributes.current.raster.window], [0x0B08, c => c.state.attributes.current.raster.valid],
  [0x0B09, c => c.state.attributes.current.raster.distance],
  [0x0B11, c => c.state.attributes.point.size], [0x0B12, () => [1, MAX_LINE_WIDTH]], [0x0B13, () => WIDTH_STEP],
  [0x0B21, c => c.state.attributes.line.width], [0x0B22, () => [1, MAX_LINE_WIDTH]], [0x0B23, () => WIDTH_STEP],
  [0x0B25, c => c.state.attributes.line.pattern], [0x0B26, c => c.state.attributes.line.factor],
  [0x0B30, c => (c.lists.recording ? c.lists.recording.execute ? GL.COMPILE_AND_EXECUTE : GL.COMPILE : 0)], [0x0B31, () => MAX_NESTING], [0x0B32, c => c.state.attributes.list.base],
  [0x0B33, c => c.lists.recording?.name ?? 0], [0x0B40, ({ state: { attributes: { polygon } } }) => [polygon.frontMode, polygon.backMode]], [0x0B43, c => c.state.attributes.current.edgeFlag],
  [0x0B45, c => c.state.attributes.polygon.cullMode], [0x0B46, c => c.state.attributes.polygon.frontFace],
  [GL.LIGHT_MODEL_LOCAL_VIEWER, c => c.state.attributes.lighting.localViewer], [GL.LIGHT_MODEL_TWO_SIDE, c => c.state.attributes.lighting.twoSide],
  [GL.LIGHT_MODEL_AMBIENT, c => c.state.attributes.lighting.ambient], [0x0B54, c => c.state.attributes.lighting.shadeModel],
  [0x0B55, c => c.state.attributes.lighting.colorFace], [0x0B56, c => c.state.attributes.lighting.colorMode],
  [GL.FOG_INDEX, c => c.state.attributes.fog.index], [GL.FOG_DENSITY, c => c.state.attributes.fog.density], [GL.FOG_START, c => c.state.attributes.fog.start],
  [GL.FOG_END, c => c.state.attributes.fog.end], [GL.FOG_MODE, c => c.state.attributes.fog.mode], [GL.FOG_COLOR, c => c.state.attributes.fog.color],
  [0x0B70, ({ state: { attributes: { viewport } } }) => [viewport.near, viewport.far]], [0x0B72, c => c.state.attributes.depth.mask], [0x0B73, c => c.state.attributes.depth.clear],
  [0x0B74, c => c.state.attributes.depth.func], [0x0B80, c => c.state.attributes.accum.clear],
  [0x0B91, c => c.state.attributes.stencil.clear], [0x0B92, c => c.state.attributes.stencil.func], [0x0B93, c => c.state.attributes.stencil.valueMask],
  [0x0B94, c => c.state.attributes.stencil.fail], [0x0B95, c => c.state.attributes.stencil.depthFail], [0x0B96, c => c.state.attributes.stencil.pass],
  [0x0B97, c => c.state.attributes.stencil.ref], [0x0B98, c => c.state.attributes.stencil.writeMask],
  [0x0BA0, c => c.state.attributes.transform.matrixMode], [0x0BA2, ({ state: { attributes: { viewport: v } } }) => [v.x, v.y, v.width, v.height]],
  [0x0BA3, c => c.state.modelview.items.length], [0x0BA4, c => c.state.projection.items.length], [0x0BA5, c => c.state.textureMatrices[c.state.attributes.texture.active].items.length],
  [0x0BA6, c => [...c.state.modelview.top]], [0x0BA7, c => [...c.state.projection.top]], [0x0BA8, c => [...c.state.textureMatrices[c.state.attributes.texture.active].top]],
  [0x0BB0, c => c.state.saved.length], [0x0BB1, c => c.state.savedClient.length],
  [0x0BC1, c => c.state.attributes.colorBuffer.alphaFunc], [0x0BC2, c => c.state.attributes.colorBuffer.alphaRef],
  [0x0BE0, c => c.state.attributes.colorBuffer.destination], [0x0BE1, c => c.state.attributes.colorBuffer.source], [0x0BF0, c => c.state.attributes.colorBuffer.logicOp],
  [0x0C00, () => 0], [0x0C01, c => c.state.attributes.colorBuffer.drawBuffer], [0x0C02, c => c.state.attributes.pixelMode.readBuffer],
  [0x0C10, ({ state: { attributes: { scissor: s } } }) => [s.x, s.y, s.width, s.height]], [0x0C20, c => c.state.attributes.colorBuffer.clearIndex],
  [0x0C21, c => c.state.attributes.colorBuffer.indexMask], [0x0C22, c => c.state.attributes.colorBuffer.clear], [0x0C23, c => c.state.attributes.colorBuffer.mask],
  [0x0C30, () => false], [0x0C31, () => true], [0x0C32, c => c.doubleBuffered], [0x0C33, () => false], [0x0C40, c => c.state.renderMode],
  ...[0x0C50, 0x0C51, 0x0C52, 0x0C53, 0x0C54].map((name): [number, Query] => [name, c => c.state.attributes.hint.hints[name] ?? 0x1100]),
  ...pixelMapQueries, ...storeQueries(GL.UNPACK_SWAP_BYTES, c => c.state.unpack), ...storeQueries(GL.PACK_SWAP_BYTES, c => c.state.pack),
  [GL.MAP_COLOR, c => c.state.attributes.pixelMode.mapColor], [GL.MAP_STENCIL, c => c.state.attributes.pixelMode.mapStencil],
  [GL.INDEX_SHIFT, c => c.state.attributes.pixelMode.indexShift], [GL.INDEX_OFFSET, c => c.state.attributes.pixelMode.indexOffset],
  ...[0, 1, 2, 3].flatMap((i): [number, Query][] => [
    [COMPONENT_SCALES[i], c => c.state.attributes.pixelMode.scale[i]], [COMPONENT_SCALES[i] + 1, c => c.state.attributes.pixelMode.bias[i]],
    [0x0D52 + i, () => BIT_DEPTH], [0x0D58 + i, () => ACCUM_BITS],
  ]),
  [0x0D16, c => c.state.attributes.pixelMode.zoomX], [0x0D17, c => c.state.attributes.pixelMode.zoomY],
  [GL.DEPTH_SCALE, c => c.state.attributes.pixelMode.depthScale], [GL.DEPTH_BIAS, c => c.state.attributes.pixelMode.depthBias],
  [0x0D30, () => MAX_ORDER], [0x0D31, () => GL.LIGHTS], [0x0D32, () => GL.CLIP_PLANES], [0x0D33, () => MAX_TEXTURE_SIZE], [0x0D34, () => MAX_PIXEL_MAP],
  [0x0D35, () => MAX_ATTRIB_STACK], [0x0D36, () => MAX_STACK], [0x0D37, () => MAX_NAMES], [0x0D38, () => MAX_STACK], [0x0D39, () => MAX_STACK],
  [0x0D3A, () => [MAX_VIEWPORT, MAX_VIEWPORT]], [0x0D3B, () => MAX_ATTRIB_STACK], [0x0D50, () => SUBPIXEL_BITS], [0x0D51, () => 0],
  [0x0D56, () => DEPTH_BITS], [0x0D57, () => BIT_DEPTH], [0x0D70, c => c.state.names.length],
  [0x0DD0, c => c.state.attributes.grid.one.slice(1)], [0x0DD1, c => c.state.attributes.grid.one[0]],
  [0x0DD2, ({ state: { attributes: { grid: { two } } } }) => [two[1], two[2], two[4], two[5]]], [0x0DD3, ({ state: { attributes: { grid: { two } } } }) => [two[0], two[3]]],
  [0x0DF1, c => c.hits.feedback.size], [0x0DF2, c => c.hits.feedback.type], [0x0DF4, c => c.hits.selection.size],
  [0x2A00, c => c.state.attributes.polygon.offsetUnits], [0x8038, c => c.state.attributes.polygon.offsetFactor],
  [0x8068, c => c.textures.unit.bound[GL.TEXTURE_1D]], [0x8069, c => c.textures.unit.bound[GL.TEXTURE_2D]],
  [0x8005, c => c.state.attributes.colorBuffer.blendColor], [0x8009, c => c.state.attributes.colorBuffer.equation],
  ...arrayQueries(GL.VERTEX_ARRAY, c => c.state.arrays.vertex, ['size', 'type', 'stride'], 0x807A), ...arrayQueries(GL.NORMAL_ARRAY, c => c.state.arrays.normal, ['type', 'stride'], 0x807E),
  ...arrayQueries(GL.COLOR_ARRAY, c => c.state.arrays.color, ['size', 'type', 'stride'], 0x8081), ...arrayQueries(GL.INDEX_ARRAY, c => c.state.arrays.index, ['type', 'stride'], 0x8085),
  ...arrayQueries(GL.TEXTURE_COORD_ARRAY, c => c.state.arrays.texCoord[c.state.clientUnit], ['size', 'type', 'stride'], 0x8088),
  ...arrayQueries(GL.EDGE_FLAG_ARRAY, c => c.state.arrays.edgeFlag, ['stride'], 0x808C),
  [0x84E0, c => GL.TEXTURE0 + c.state.attributes.texture.active], [0x84E1, c => GL.TEXTURE0 + c.state.clientUnit], [0x84E2, () => GL.TEXTURE_UNITS],
  [0x835C, c => GL.TEXTURE0_SGIS + c.state.attributes.texture.active], [0x835D, () => GL.TEXTURE_UNITS],
]);

/** The values of something that glGet knows; `scaled`: as integers they go from the lowest to the highest one */
export function query(c: GLContext, name: number): { values: number[]; scaled: boolean } | null {
  const found = QUERIES.get(name)?.(c) ?? c.isEnabled(name);
  if (found === null) return null;
  return { values: (Array.isArray(found) ? found : [found]).map(Number), scaled: SCALED.has(name) };
}
