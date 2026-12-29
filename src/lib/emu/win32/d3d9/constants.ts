// Constants of Direct3D 9 (d3d9.h, d3d9types.h, d3d9caps.h)

export const D3D_OK = 0;
export const D3DERR_NOTAVAILABLE = 0x8876086A;
export const D3DERR_INVALIDCALL = 0x8876086C;

export const D3DDEVTYPE_HAL = 1;

export const D3DRTYPE = { surface: 1, volume: 2, texture: 3, volumeTexture: 4, cubeTexture: 5, vertexBuffer: 6, indexBuffer: 7 } as const;

const fourCC = (text: string): number => [...text].reduce((value, char, i) => value | (char.charCodeAt(0) << (i * 8)), 0) >>> 0;

export const D3DFMT = {
  UNKNOWN: 0, A8R8G8B8: 21, X8R8G8B8: 22, R5G6B5: 23, X1R5G5B5: 24, A1R5G5B5: 25, A4R4G4B4: 26, A8: 28,
  A8B8G8R8: 32, X8B8G8R8: 33, L8: 50, A8L8: 51, P8: 41, V8U8: 60, L6V5U5: 61, X8L8V8U8: 62, Q8W8V8U8: 63, V16U16: 64,
  G16R16: 34, A2B10G10R10: 31, A16B16G16R16: 36, D32: 71, D15S1: 73, D24S8: 75, D24X8: 77, D16: 80, INDEX16: 101, INDEX32: 102,
  R16F: 111, G16R16F: 112, A16B16G16R16F: 113, R32F: 114, G32R32F: 115, A32B32G32R32F: 116, DXT1: fourCC('DXT1'), DXT2: fourCC('DXT2'), DXT3: fourCC('DXT3'), DXT4: fourCC('DXT4'), DXT5: fourCC('DXT5'),
} as const;

export const D3DUSAGE_RENDERTARGET = 0x1, D3DUSAGE_DEPTHSTENCIL = 0x2;
export const D3DUSAGE_QUERY_SRGBREAD = 0x10000, D3DUSAGE_QUERY_FILTER = 0x20000, D3DUSAGE_QUERY_SRGBWRITE = 0x40000;
export const D3DUSAGE_QUERY_VERTEXTEXTURE = 0x100000;

export const SIZEOF_D3DCAPS9 = 304;
export const SIZEOF_D3DADAPTER_IDENTIFIER9 = 1100; // packed to 4 bytes

export const D3DUSAGE_DYNAMIC = 0x200, D3DUSAGE_AUTOGENMIPMAP = 0x400;
export const D3DPOOL = { default: 0, managed: 1, systemMemory: 2, scratch: 3 } as const;
export const D3DLOCK_READONLY = 0x10, D3DLOCK_NOOVERWRITE = 0x1000, D3DLOCK_DISCARD = 0x2000;
export const D3DCLEAR_TARGET = 1, D3DCLEAR_ZBUFFER = 2, D3DCLEAR_STENCIL = 4;
export const S_FALSE = 1;
export const D3DERR_NOTFOUND = 0x88760866, D3DERR_OUTOFVIDEOMEMORY = 0x8876017C;

/** D3DRENDERSTATETYPE */
export const RS = {
  zEnable: 7, fillMode: 8, shadeMode: 9, zWriteEnable: 14, alphaTestEnable: 15, srcBlend: 19, destBlend: 20, cullMode: 22, zFunc: 23,
  alphaRef: 24, alphaFunc: 25, ditherEnable: 26, alphaBlendEnable: 27, fogEnable: 28, specularEnable: 29, fogColor: 34, fogTableMode: 35,
  fogStart: 36, fogEnd: 37, fogDensity: 38, stencilEnable: 52, stencilFail: 53, stencilZFail: 54, stencilPass: 55, stencilFunc: 56,
  stencilRef: 57, stencilMask: 58, stencilWriteMask: 59, textureFactor: 60, clipping: 136, lighting: 137, ambient: 139, fogVertexMode: 140,
  colorVertex: 141, localViewer: 142, normalizeNormals: 143, diffuseMaterialSource: 145, specularMaterialSource: 146, ambientMaterialSource: 147,
  emissiveMaterialSource: 148, pointSize: 154, pointSizeMin: 155, pointScaleA: 158, multisampleAntialias: 161, multisampleMask: 162,
  pointSizeMax: 166, colorWriteEnable: 168, blendOp: 171, scissorTestEnable: 174, slopeScaleDepthBias: 175, twoSidedStencilMode: 185,
  ccwStencilFail: 186, ccwStencilZFail: 187, ccwStencilPass: 188, ccwStencilFunc: 189, colorWriteEnable1: 190, blendFactor: 193,
  srgbWriteEnable: 194, depthBias: 195, separateAlphaBlendEnable: 206, srcBlendAlpha: 207, destBlendAlpha: 208, blendOpAlpha: 209,
} as const;

/** D3DSAMPLERSTATETYPE */
export const SAMP = {
  addressU: 1, addressV: 2, addressW: 3, borderColor: 4, magFilter: 5, minFilter: 6, mipFilter: 7, mipMapLodBias: 8, maxMipLevel: 9,
  maxAnisotropy: 10, srgbTexture: 11, elementIndex: 12, dmapOffset: 13,
} as const;

/** D3DTEXTURESTAGESTATETYPE */
export const TSS = {
  colorOp: 1, colorArg1: 2, colorArg2: 3, alphaOp: 4, alphaArg1: 5, alphaArg2: 6, bumpEnvMat00: 7, texCoordIndex: 11,
  bumpEnvLScale: 22, bumpEnvLOffset: 23, textureTransformFlags: 24, colorArg0: 26, alphaArg0: 27, resultArg: 28, constant: 32,
} as const;

/** D3DTRANSFORMSTATETYPE */
export const TS = { view: 2, projection: 3, texture0: 16, world: 256 } as const;
