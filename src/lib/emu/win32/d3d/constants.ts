export const D3D_OK = 0;
const D3DERR = (code: number): number => (0x88760000 | code) >>> 0;
export const D3DERR_INVALID_DEVICE = D3DERR(701);
export const D3DERR_NOVIEWPORTS = D3DERR(785), D3DERR_SCENE_IN_SCENE = D3DERR(760), D3DERR_SCENE_NOT_IN_SCENE = D3DERR(761);
export const D3DERR_INVALIDVERTEXTYPE = D3DERR(2075);

/** First DWORD of the interface ids */
export const IID_IDIRECT3D3 = 0xBB223240;
export const IID_IDIRECT3DTEXTURE2 = 0x93281502, IID_IDIRECT3DTEXTURE = 0x2CDCD9E0;
/** The interface versions under which a surface keeps its texture interfaces */
export const TEXTURE_VERSION = 'texture';

/** Device ids: the first DWORD and the others */
export const HAL_DEVICE = [0x84E63DE0, 0x11CF46AA, 0x00006F81, 0x6E1520C0];
export const RGB_DEVICE = [0xA4665C60, 0x11CF2673, 0xAA001AA3, 0x5633B900];
export const MMX_DEVICE = [0x881949A1, 0x11D0D6F3, 0xA000AB89, 0x294105C9];

export const PRIMITIVE = { points: 1, lines: 2, lineStrip: 3, triangles: 4, strip: 5, fan: 6 };

export const FVF = {
  position: 0x00E, xyz: 0x002, xyzrhw: 0x004, normal: 0x010, reserved: 0x020, diffuse: 0x040, specular: 0x080,
  textureCountShift: 8, textureCountMask: 0xF, textureSizeShift: 16,
};
/** Number of floats of a texture coordinate set by its two format bits */
export const TEXTURE_COORDINATE_SIZES = [2, 3, 4, 1];

export const RENDER_STATE = {
  textureHandle: 1, textureAddress: 3, perspective: 4, wrapU: 5, wrapV: 6, zEnable: 7, fillMode: 8, shadeMode: 9, zWrite: 14, alphaTest: 15,
  magFilter: 17, minFilter: 18, srcBlend: 19, destBlend: 20, textureBlend: 21, cullMode: 22, zFunc: 23, alphaRef: 24, alphaFunc: 25,
  alphaBlend: 27, fogEnable: 28, specular: 29, fogColor: 34, fogTableMode: 35, fogStart: 36, fogEnd: 37, fogDensity: 38,
  colorKey: 41, borderColor: 43, textureAddressU: 44, textureAddressV: 45, mipLodBias: 46, zBias: 47, anisotropy: 49,
  stencilEnable: 52, stencilFail: 53, stencilZFail: 54, stencilPass: 55, stencilFunc: 56, stencilRef: 57, stencilMask: 58, stencilWriteMask: 59,
  textureFactor: 60,
};
export const STAGE_STATE = {
  colorOp: 1, colorArg1: 2, colorArg2: 3, alphaOp: 4, alphaArg1: 5, alphaArg2: 6, coordinates: 11, address: 12, addressU: 13, addressV: 14,
  borderColor: 15, magFilter: 16, minFilter: 17, mipFilter: 18, mipLodBias: 19, maxMipLevel: 20, maxAnisotropy: 21,
};
export const LIGHT_STATE = { material: 1, ambient: 2, colorModel: 3, fogMode: 4, fogStart: 5, fogEnd: 6, fogDensity: 7, colorVertex: 8 };
export const FOG_MODE = { none: 0, exp: 1, exp2: 2, linear: 3 };
export const FILL = { point: 1, wireframe: 2, solid: 3 };

export const SHADE_FLAT = 1, SHADE_GOURAUD = 2;
export const CULL = { none: 1, clockwise: 2, counterclockwise: 3 };
export const COMPARE = { never: 1, less: 2, equal: 3, lessEqual: 4, greater: 5, notEqual: 6, greaterEqual: 7, always: 8 };
export const BLEND = {
  zero: 1, one: 2, srcColor: 3, invSrcColor: 4, srcAlpha: 5, invSrcAlpha: 6, destAlpha: 7, invDestAlpha: 8,
  destColor: 9, invDestColor: 10, srcAlphaSat: 11, bothSrcAlpha: 12, bothInvSrcAlpha: 13,
};
export const TEXTURE_OP = {
  disable: 1, selectArg1: 2, selectArg2: 3, modulate: 4, modulate2x: 5, modulate4x: 6, add: 7, addSigned: 8, addSigned2x: 9,
  subtract: 10, addSmooth: 11, blendDiffuseAlpha: 12, blendTextureAlpha: 13, blendFactorAlpha: 14,
  blendTextureAlphaPm: 15, blendCurrentAlpha: 16, modulateAlphaAddColor: 18, modulateColorAddAlpha: 19, modulateInvAlphaAddColor: 20,
  modulateInvColorAddAlpha: 21, dotProduct3: 24,
};
export const TEXTURE_ARG = { diffuse: 0, current: 1, texture: 2, factor: 3, specular: 4, mask: 0xF, complement: 0x10, alphaReplicate: 0x20 };
export const ADDRESS_MODE = { wrap: 1, mirror: 2, clamp: 3, border: 4 };
export const FILTER_LINEAR = 2;
/** D3DTFN_ANISOTROPIC, and the D3DTFP_ values for mipmaps */
export const MIN_ANISOTROPIC = 3, MIP_NONE = 1, MIP_POINT = 2, MIP_LINEAR = 3;
/** D3DTBLEND: what a single texture does with the vertex color */
export const TEXTURE_BLEND = { decal: 1, modulate: 2, decalAlpha: 3, modulateAlpha: 4, copy: 7, add: 8 };

export const TRANSFORM = { world: 1, view: 2, projection: 3 };
export const CLEAR = { target: 1, depth: 2, stencil: 4 };

export const DEVICE_DESC = {
  size: 252, sizeDx5: 204, flags: 4, colorModel: 8, deviceCaps: 12, transform: 16, clipping: 24, lighting: 28, lines: 44, triangles: 100,
  renderDepths: 156, depthDepths: 160, minTextureWidth: 172, minTextureHeight: 176, maxTextureWidth: 180, maxTextureHeight: 184,
  maxTextureRepeat: 204, maxAspectRatio: 208, maxAnisotropy: 212, guardBand: 216, stencilCaps: 236,
  fvfCaps: 240, textureOps: 244, textureStages: 248, primitive: 56,
};

/** D3DCLIP_* */
export const CLIP = { left: 1, right: 2, top: 4, bottom: 8, front: 0x10, back: 0x20 };
export const D3DTRANSFORM_CLIPPED = 1;
/** D3DTRANSFORMDATA */
export const TRANSFORM_DATA = {
  input: 4, inputSize: 8, output: 12, outputSize: 16, homogeneous: 20,
  clipIntersection: 28, clipUnion: 32, extent: 36,
};
export const SIZEOF_HVERTEX = 16;

export const DRAW_DO_NOT_LIGHT = 0x4; // D3DDP_DONOTLIGHT
export const VERTEX_OPERATION = { transform: 0x1, clip: 0x4, extents: 0x8, light: 0x400 };
/** D3DLIGHT2; the older D3DLIGHT ends before the flags and is always active */
export const LIGHT = {
  size: 80, type: 4, color: 8, position: 24, direction: 36, range: 48, falloff: 52, attenuation: 56, theta: 68, phi: 72, flags: 76,
};
export const LIGHT_TYPE = { point: 1, spot: 2, directional: 3, parallelPoint: 4 };
export const LIGHT_ACTIVE = 1, LIGHT_NO_SPECULAR = 2;
