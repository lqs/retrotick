import type { ComClass } from '../com-class';
import type { DirectDraw } from '../ddraw/context';
import type { Gpu } from './gpu';
import type { ViewportObject } from './device';
import type { Light, Material } from './lighting';

export interface VertexBuffer { fvf: number; count: number; caps: number; address: number; references: number }

/** The objects that Direct3D methods refer to by address */
export interface D3DObjects {
  viewports: ComClass<ViewportObject>;
  materials: ComClass<Material>;
  lights: ComClass<Light>;
  vertexBuffers: ComClass<VertexBuffer>;
  /** Null without WebGL2: then everything is drawn in software */
  gpu(): Gpu | null;
  isDeviceId(id: number): boolean;
  direct3dOf(owner: DirectDraw): number;
}
