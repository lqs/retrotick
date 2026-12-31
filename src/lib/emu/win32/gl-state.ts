/** What belongs to one rendering context (HGLRC), apart from the picture: that belongs to the window it draws on */
import { mat4Identity } from './gl-matrix';

const GL_MODELVIEW = 0x1700, GL_MODULATE = 0x2100, GL_COMPILE = 0x1300;

export interface LightState {
  position: Float32Array; // vec4 in eye space
  ambient: Float32Array;  // vec4
  diffuse: Float32Array;  // vec4
}

export interface DisplayListEntry {
  fn: () => void;
}

interface EvaluatorMap {
  u1: number; u2: number; ustride: number; uorder: number;
  v1: number; v2: number; vstride: number; vorder: number;
  points: Float32Array;
}

/** Display lists and textures: wglShareLists lets several contexts use the same ones */
export class GLObjects {
  textures = new Map<number, WebGLTexture>();
  nextTexId = 1;
  displayLists = new Map<number, DisplayListEntry[]>();
}

const defaultLight = (): LightState => ({
  position: new Float32Array([0, 0, 1, 0]),
  ambient: new Float32Array([0, 0, 0, 1]),
  diffuse: new Float32Array([1, 1, 1, 1]),
});

export class GLState {
  objects = new GLObjects();

  /** The settings kept by WebGL itself, each as the call that makes it */
  settings = new Map<string, () => void>();

  /** Left, bottom, width and height */
  viewport: [number, number, number, number] = [0, 0, 0, 0];

  matrixMode = GL_MODELVIEW;
  modelviewStack: Float32Array[] = [mat4Identity()];
  projectionStack: Float32Array[] = [mat4Identity()];

  curNormal = [0, 0, 1];
  curColor = [1, 1, 1, 1];
  curTexCoord = [0, 0];

  lightingEnabled = false;
  light0Enabled = false;
  light1Enabled = false;
  textureEnabled = false;
  light0 = defaultLight();
  light1 = defaultLight();
  lightModelAmbient = new Float32Array([0.2, 0.2, 0.2, 1.0]);
  texEnvMode = GL_MODULATE;

  // Material state — OpenGL 1.x defaults. Used when GL_COLOR_MATERIAL is off.
  // When GL_COLOR_MATERIAL is on, per-vertex color drives matAmbient and
  // matDiffuse instead (default mode is GL_AMBIENT_AND_DIFFUSE).
  // GL_COLOR_MATERIAL defaults to GL_FALSE per the OpenGL 1.x spec — apps
  // that want vertex colors to drive lighting must explicitly enable it.
  // For convenience, glColor3f/4f also updates matAmbient + matDiffuse so
  // legacy apps that skip the enable still get colored materials.
  matAmbient = new Float32Array([0.2, 0.2, 0.2, 1.0]);
  matDiffuse = new Float32Array([0.8, 0.8, 0.8, 1.0]);
  matEmission = new Float32Array([0, 0, 0, 1]);
  colorMaterialEnabled = false;

  recordingList = -1;
  recordingMode = GL_COMPILE;
  currentRecording: DisplayListEntry[] = [];
  listBase = 0;

  autoNormalEnabled = false;
  evalMaps = new Map<number, EvaluatorMap>();
  evalGridUn = 1; evalGridU1 = 0; evalGridU2 = 1;
  evalGridVn = 1; evalGridV1 = 0; evalGridV2 = 1;

  // Vertex arrays (client-side)
  vertexArrayEnabled = false;
  normalArrayEnabled = false;
  vertexArraySize = 3;
  vertexArrayStride = 0;
  vertexArrayData: Float32Array | null = null;
  normalArrayStride = 0;
  normalArrayData: Float32Array | null = null;
}
