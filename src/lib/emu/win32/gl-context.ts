// OpenGL 1.x fixed-function pipeline emulation via WebGL2
import { mat4Identity, mat4Multiply, mat4Translate, mat4Scale, mat4Rotate, mat4Perspective, mat4Ortho, mat4Frustum, mat4LookAt, mat3NormalFromMat4, bernstein } from './gl-matrix';
import { GLState } from './gl-state';

// GL constants
const GL_POINTS = 0x0000, GL_LINES = 0x0001, GL_LINE_STRIP = 0x0003;
const GL_TRIANGLES = 0x0004, GL_TRIANGLE_STRIP = 0x0005, GL_TRIANGLE_FAN = 0x0006;
const GL_QUADS = 0x0007, GL_QUAD_STRIP = 0x0008, GL_POLYGON = 0x0009;

const GL_DEPTH_TEST = 0x0B71, GL_CULL_FACE = 0x0B44, GL_BLEND = 0x0BE2;
const GL_LIGHTING = 0x0B50, GL_LIGHT0 = 0x4000, GL_LIGHT1 = 0x4001;
const GL_TEXTURE_2D = 0x0DE1, GL_SCISSOR_TEST = 0x0C11;
const GL_NORMALIZE = 0x0BA1, GL_COLOR_MATERIAL = 0x0B57;
const GL_AUTO_NORMAL = 0x0D80;
const GL_MAP2_VERTEX_3 = 0x0DB7, GL_MAP2_VERTEX_4 = 0x0DB8, GL_MAP2_NORMAL = 0x0DB2;

const GL_MODELVIEW = 0x1700, GL_PROJECTION = 0x1701;

const GL_AMBIENT = 0x1200, GL_DIFFUSE = 0x1201, GL_SPECULAR = 0x1202;
const GL_POSITION = 0x1203, GL_AMBIENT_AND_DIFFUSE = 0x1602;
const GL_LIGHT_MODEL_AMBIENT = 0x0B53, GL_LIGHT_MODEL_TWO_SIDE = 0x0B52;

const GL_FRONT = 0x0404, GL_BACK = 0x0405, GL_FRONT_AND_BACK = 0x0408;
const GL_CW = 0x0900, GL_CCW = 0x0901;

const GL_COLOR_BUFFER_BIT = 0x4000, GL_DEPTH_BUFFER_BIT = 0x100;

const GL_TEXTURE_MAG_FILTER = 0x2800, GL_TEXTURE_MIN_FILTER = 0x2801;
const GL_TEXTURE_WRAP_S = 0x2802, GL_TEXTURE_WRAP_T = 0x2803;
const GL_NEAREST = 0x2600, GL_LINEAR = 0x2601;
const GL_NEAREST_MIPMAP_NEAREST = 0x2700, GL_LINEAR_MIPMAP_NEAREST = 0x2701;
const GL_NEAREST_MIPMAP_LINEAR = 0x2702, GL_LINEAR_MIPMAP_LINEAR = 0x2703;
const GL_REPEAT = 0x2901, GL_CLAMP = 0x2900;
const GL_CLAMP_TO_EDGE = 0x812F;

const GL_RGBA = 0x1908, GL_RGB = 0x1907, GL_LUMINANCE = 0x1909;
const GL_LUMINANCE_ALPHA = 0x190A, GL_ALPHA = 0x1906;
const GL_BGR = 0x80E0, GL_BGRA = 0x80E1;
const GL_UNSIGNED_BYTE = 0x1401;

const GL_COMPILE = 0x1300, GL_COMPILE_AND_EXECUTE = 0x1301;

const GL_FLAT = 0x1D00, GL_SMOOTH = 0x1D01;

const GL_FILL = 0x1B02;

const GL_SRC_ALPHA = 0x0302, GL_ONE_MINUS_SRC_ALPHA = 0x0303;

const GL_VERTEX_ARRAY = 0x8074, GL_NORMAL_ARRAY = 0x8075;
const GL_COLOR_ARRAY = 0x8076, GL_TEXTURE_COORD_ARRAY = 0x8078;
const GL_FLOAT = 0x1406;
const GL_UNSIGNED_SHORT = 0x1403, GL_UNSIGNED_INT = 0x1405;

const GL_VENDOR = 0x1F00, GL_RENDERER = 0x1F01, GL_VERSION = 0x1F02, GL_EXTENSIONS = 0x1F03;
const GL_MAX_TEXTURE_SIZE = 0x0D33, GL_MAX_LIGHTS = 0x0D31;

const GL_TEXTURE_ENV = 0x2300, GL_TEXTURE_ENV_MODE = 0x2200;
const GL_MODULATE = 0x2100, GL_DECAL = 0x2101, GL_REPLACE = 0x1E01;

// Vertex shader source
const VERT_SRC = `#version 300 es
precision highp float;
in vec3 aPosition;
in vec3 aNormal;
in vec4 aColor;
in vec2 aTexCoord;

uniform mat4 uModelView;
uniform mat4 uProjection;
uniform mat3 uNormalMatrix;

out vec3 vNormal;
out vec4 vColor;
out vec2 vTexCoord;
out vec3 vEyePos;

void main() {
  vec4 eyePos = uModelView * vec4(aPosition, 1.0);
  vEyePos = eyePos.xyz;
  gl_Position = uProjection * eyePos;
  vNormal = uNormalMatrix * aNormal;
  vColor = aColor;
  vTexCoord = aTexCoord;
}`;

// Fragment shader source.
//
// Lighting follows the OpenGL 1.x fixed-function model:
//   final = matEmission
//         + matAmbient * lightModelAmbient
//         + Σlights[ matAmbient * lightAmbient
//                  + matDiffuse * lightDiffuse * max(N·L, 0) ]
//
// When GL_COLOR_MATERIAL is enabled (the default in this implementation —
// it's effectively always on so apps that rely on glColor "just work"),
// the per-vertex color overrides matAmbient and matDiffuse. When disabled,
// the material set by glMaterialfv is used (default: amb=0.2, dif=0.8).
const FRAG_SRC = `#version 300 es
precision highp float;

in vec3 vNormal;
in vec4 vColor;
in vec2 vTexCoord;
in vec3 vEyePos;

uniform bool uLightingEnabled;
uniform bool uColorMaterial;
uniform bool uLight0Enabled;
uniform bool uLight1Enabled;
uniform vec4 uLight0Position;
uniform vec4 uLight0Ambient;
uniform vec4 uLight0Diffuse;
uniform vec4 uLight1Position;
uniform vec4 uLight1Ambient;
uniform vec4 uLight1Diffuse;
uniform vec4 uLightModelAmbient;
uniform vec4 uMatAmbient;
uniform vec4 uMatDiffuse;
uniform vec4 uMatEmission;

uniform bool uTextureEnabled;
uniform sampler2D uTexture;
uniform int uTexEnvMode; // 0=modulate, 1=decal, 2=replace

out vec4 fragColor;

vec4 computeLight(bool enabled, vec4 lightPos, vec4 lightAmb, vec4 lightDiff,
                  vec3 N, vec3 eyePos, vec4 matAmb, vec4 matDif) {
  if (!enabled) return vec4(0.0);
  vec4 result = lightAmb * matAmb;
  vec3 L;
  if (lightPos.w == 0.0) {
    L = normalize(lightPos.xyz);
  } else {
    L = normalize(lightPos.xyz - eyePos);
  }
  float NdotL = max(dot(N, L), 0.0);
  result += lightDiff * matDif * NdotL;
  return result;
}

void main() {
  vec4 baseColor;

  if (uLightingEnabled) {
    // GL_COLOR_MATERIAL with default mode GL_AMBIENT_AND_DIFFUSE: per-vertex
    // color drives both ambient and diffuse material reflectance. When off,
    // use the static material set via glMaterialfv.
    vec4 matAmb = uColorMaterial ? vColor : uMatAmbient;
    vec4 matDif = uColorMaterial ? vColor : uMatDiffuse;

    vec3 N = normalize(vNormal);
    vec4 litColor = uMatEmission + uLightModelAmbient * matAmb;
    litColor += computeLight(uLight0Enabled, uLight0Position, uLight0Ambient, uLight0Diffuse, N, vEyePos, matAmb, matDif);
    litColor += computeLight(uLight1Enabled, uLight1Position, uLight1Ambient, uLight1Diffuse, N, vEyePos, matAmb, matDif);
    litColor.a = matDif.a;
    baseColor = litColor;
  } else {
    baseColor = vColor;
  }

  if (uTextureEnabled) {
    vec4 texColor = texture(uTexture, vTexCoord);
    if (uTexEnvMode == 2) {
      baseColor = texColor;
    } else if (uTexEnvMode == 1) {
      baseColor = vec4(mix(baseColor.rgb, texColor.rgb, texColor.a), baseColor.a);
    } else {
      baseColor *= texColor;
    }
  }

  fragColor = baseColor;
}`;

/**
 * The picture of one window or bitmap, and the machinery that draws on it. Several rendering contexts can draw on it
 * in turn: `state` is what belongs to the current one.
 */
export class GL1Context {
  canvas: OffscreenCanvas;
  gl: WebGL2RenderingContext;
  private program: WebGLProgram;

  // Attribute locations
  private aPosition: number;
  private aNormal: number;
  private aColor: number;
  private aTexCoord: number;

  // Uniform locations
  private uModelView: WebGLUniformLocation;
  private uProjection: WebGLUniformLocation;
  private uNormalMatrix: WebGLUniformLocation;
  private uLightingEnabled: WebGLUniformLocation;
  private uLight0Enabled: WebGLUniformLocation;
  private uLight1Enabled: WebGLUniformLocation;
  private uLight0Position: WebGLUniformLocation;
  private uLight0Ambient: WebGLUniformLocation;
  private uLight0Diffuse: WebGLUniformLocation;
  private uLight1Position: WebGLUniformLocation;
  private uLight1Ambient: WebGLUniformLocation;
  private uLight1Diffuse: WebGLUniformLocation;
  private uLightModelAmbient: WebGLUniformLocation;
  private uColorMaterial: WebGLUniformLocation;
  private uMatAmbient: WebGLUniformLocation;
  private uMatDiffuse: WebGLUniformLocation;
  private uMatEmission: WebGLUniformLocation;
  private uTextureEnabled: WebGLUniformLocation;
  private uTexture: WebGLUniformLocation;
  private uTexEnvMode: WebGLUniformLocation;

  private state: GLState;

  // Immediate mode — pre-allocated growing buffers
  private beginMode = -1;
  private imPos = new Float32Array(1024 * 3);
  private imNorm = new Float32Array(1024 * 3);
  private imCol = new Float32Array(1024 * 4);
  private imTc = new Float32Array(1024 * 2);
  private imCount = 0;   // number of vertices
  private imCapacity = 1024;

  // VBO/VAO
  private vao: WebGLVertexArrayObject;
  private posBuf: WebGLBuffer;
  private normBuf: WebGLBuffer;
  private colBuf: WebGLBuffer;
  private tcBuf: WebGLBuffer;

  // Shade model
  private _shadeModel = GL_SMOOTH;
  private _lightModelTwoSide = false;
  private _shininess = 0;

  // Reusable EBO for quads/quad_strip
  private eboBuf: WebGLBuffer | null = null;

  // Uniform dirty flag
  private uniformsDirty = true;

  // Debug counter
  drawCount = 0;

  constructor(width: number, height: number) {
    this.canvas = new OffscreenCanvas(width, height);
    const gl = this.canvas.getContext('webgl2', {
      preserveDrawingBuffer: true,
      alpha: false,
      depth: true,
      antialias: true,
    });
    if (!gl) throw new Error('WebGL2 not available');
    this.gl = gl;

    // Compile shaders
    const vs = this.compileShader(gl.VERTEX_SHADER, VERT_SRC);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, FRAG_SRC);
    this.program = gl.createProgram()!;
    gl.attachShader(this.program, vs);
    gl.attachShader(this.program, fs);
    gl.linkProgram(this.program);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
      throw new Error('Shader link: ' + gl.getProgramInfoLog(this.program));
    }
    gl.useProgram(this.program);

    // Get locations
    this.aPosition = gl.getAttribLocation(this.program, 'aPosition');
    this.aNormal = gl.getAttribLocation(this.program, 'aNormal');
    this.aColor = gl.getAttribLocation(this.program, 'aColor');
    this.aTexCoord = gl.getAttribLocation(this.program, 'aTexCoord');

    this.uModelView = gl.getUniformLocation(this.program, 'uModelView')!;
    this.uProjection = gl.getUniformLocation(this.program, 'uProjection')!;
    this.uNormalMatrix = gl.getUniformLocation(this.program, 'uNormalMatrix')!;
    this.uLightingEnabled = gl.getUniformLocation(this.program, 'uLightingEnabled')!;
    this.uLight0Enabled = gl.getUniformLocation(this.program, 'uLight0Enabled')!;
    this.uLight1Enabled = gl.getUniformLocation(this.program, 'uLight1Enabled')!;
    this.uLight0Position = gl.getUniformLocation(this.program, 'uLight0Position')!;
    this.uLight0Ambient = gl.getUniformLocation(this.program, 'uLight0Ambient')!;
    this.uLight0Diffuse = gl.getUniformLocation(this.program, 'uLight0Diffuse')!;
    this.uLight1Position = gl.getUniformLocation(this.program, 'uLight1Position')!;
    this.uLight1Ambient = gl.getUniformLocation(this.program, 'uLight1Ambient')!;
    this.uLight1Diffuse = gl.getUniformLocation(this.program, 'uLight1Diffuse')!;
    this.uLightModelAmbient = gl.getUniformLocation(this.program, 'uLightModelAmbient')!;
    this.uColorMaterial = gl.getUniformLocation(this.program, 'uColorMaterial')!;
    this.uMatAmbient = gl.getUniformLocation(this.program, 'uMatAmbient')!;
    this.uMatDiffuse = gl.getUniformLocation(this.program, 'uMatDiffuse')!;
    this.uMatEmission = gl.getUniformLocation(this.program, 'uMatEmission')!;
    this.uTextureEnabled = gl.getUniformLocation(this.program, 'uTextureEnabled')!;
    this.uTexture = gl.getUniformLocation(this.program, 'uTexture')!;
    this.uTexEnvMode = gl.getUniformLocation(this.program, 'uTexEnvMode')!;

    // Create VAO and buffers
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.posBuf = gl.createBuffer()!;
    this.normBuf = gl.createBuffer()!;
    this.colBuf = gl.createBuffer()!;
    this.tcBuf = gl.createBuffer()!;

    this.eboBuf = gl.createBuffer()!;

    // Setup attributes
    this.setupAttrib(this.aPosition, this.posBuf, 3);
    this.setupAttrib(this.aNormal, this.normBuf, 3);
    this.setupAttrib(this.aColor, this.colBuf, 4);
    this.setupAttrib(this.aTexCoord, this.tcBuf, 2);

    this.state = this.createState();
    this.use(this.state);
  }

  /** The state of a new rendering context */
  createState(): GLState {
    const gl = this.gl, { width, height } = this.canvas;
    const state = new GLState();
    state.viewport = [0, 0, width, height];
    const defaults: [string, () => void][] = [
      ['depthTest', () => gl.enable(gl.DEPTH_TEST)],
      ['cullFace', () => gl.disable(gl.CULL_FACE)],
      ['blend', () => gl.disable(gl.BLEND)],
      ['scissorTest', () => gl.disable(gl.SCISSOR_TEST)],
      ['viewport', () => gl.viewport(0, 0, width, height)],
      ['scissor', () => gl.scissor(0, 0, width, height)],
      ['culledFace', () => gl.cullFace(gl.BACK)],
      ['frontFace', () => gl.frontFace(gl.CCW)],
      ['colorMask', () => gl.colorMask(true, true, true, true)],
      ['depthMask', () => gl.depthMask(true)],
      ['depthFunc', () => gl.depthFunc(gl.LEQUAL)],
      ['stencilMask', () => gl.stencilMask(0xFFFFFFFF)],
      ['stencilFunc', () => gl.stencilFunc(gl.ALWAYS, 0, 0xFFFFFFFF)],
      ['stencilOp', () => gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP)],
      ['polygonOffset', () => gl.polygonOffset(0, 0)],
      ['blendFunc', () => gl.blendFunc(gl.ONE, gl.ZERO)],
      ['clearColor', () => gl.clearColor(0, 0, 0, 1)],
      ['clearDepth', () => gl.clearDepth(1)],
      ['clearStencil', () => gl.clearStencil(0)],
      ['unpackAlignment', () => gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)],
      ['texture', () => gl.bindTexture(gl.TEXTURE_2D, state.objects.textures.get(0)!)],
    ];
    for (const [name, apply] of defaults) state.settings.set(name, apply);

    // Create default texture 0 (desktop OpenGL has a default texture; WebGL does not)
    const texture = gl.createTexture()!;
    state.objects.textures.set(0, texture);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    this.state?.settings.get('texture')?.();
    return state;
  }

  /** Go on with the state of another rendering context */
  use(state: GLState): void {
    this.state = state;
    for (const apply of state.settings.values()) apply();
    this.uniformsDirty = true;
  }

  /** Change a setting that WebGL keeps, so that it comes back with the rendering context */
  private set(name: string, apply: () => void): void {
    this.state.settings.set(name, apply);
    apply();
  }

  get listBase(): number { return this.state.listBase; }
  set listBase(base: number) { this.state.listBase = base; }

  private compileShader(type: number, src: string): WebGLShader {
    const s = this.gl.createShader(type)!;
    this.gl.shaderSource(s, src);
    this.gl.compileShader(s);
    if (!this.gl.getShaderParameter(s, this.gl.COMPILE_STATUS)) {
      throw new Error('Shader compile: ' + this.gl.getShaderInfoLog(s));
    }
    return s;
  }

  private setupAttrib(loc: number, buf: WebGLBuffer, size: number): void {
    if (loc < 0) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  }

  private get currentMatrix(): Float32Array {
    const stack = this.state.matrixMode === GL_PROJECTION ? this.state.projectionStack : this.state.modelviewStack;
    return stack[stack.length - 1];
  }

  private set currentMatrix(m: Float32Array) {
    const stack = this.state.matrixMode === GL_PROJECTION ? this.state.projectionStack : this.state.modelviewStack;
    stack[stack.length - 1] = m;
  }

  get modelview(): Float32Array { return this.state.modelviewStack[this.state.modelviewStack.length - 1]; }
  get projection(): Float32Array { return this.state.projectionStack[this.state.projectionStack.length - 1]; }

  private markDirty(): void { this.uniformsDirty = true; }

  private syncUniforms(): void {
    if (!this.uniformsDirty) return;
    this.uniformsDirty = false;
    const gl = this.gl;
    gl.uniformMatrix4fv(this.uModelView, false, this.modelview);
    gl.uniformMatrix4fv(this.uProjection, false, this.projection);
    gl.uniformMatrix3fv(this.uNormalMatrix, false, mat3NormalFromMat4(this.modelview));
    gl.uniform1i(this.uLightingEnabled, this.state.lightingEnabled ? 1 : 0);
    gl.uniform1i(this.uLight0Enabled, this.state.light0Enabled ? 1 : 0);
    gl.uniform1i(this.uLight1Enabled, this.state.light1Enabled ? 1 : 0);
    gl.uniform4fv(this.uLight0Position, this.state.light0.position);
    gl.uniform4fv(this.uLight0Ambient, this.state.light0.ambient);
    gl.uniform4fv(this.uLight0Diffuse, this.state.light0.diffuse);
    gl.uniform4fv(this.uLight1Position, this.state.light1.position);
    gl.uniform4fv(this.uLight1Ambient, this.state.light1.ambient);
    gl.uniform4fv(this.uLight1Diffuse, this.state.light1.diffuse);
    gl.uniform4fv(this.uLightModelAmbient, this.state.lightModelAmbient);
    gl.uniform1i(this.uColorMaterial, this.state.colorMaterialEnabled ? 1 : 0);
    gl.uniform4fv(this.uMatAmbient, this.state.matAmbient);
    gl.uniform4fv(this.uMatDiffuse, this.state.matDiffuse);
    gl.uniform4fv(this.uMatEmission, this.state.matEmission);
    gl.uniform1i(this.uTextureEnabled, this.state.textureEnabled ? 1 : 0);
    gl.uniform1i(this.uTexture, 0);
    const envMode = this.state.texEnvMode === GL_DECAL ? 1 : this.state.texEnvMode === GL_REPLACE ? 2 : 0;
    gl.uniform1i(this.uTexEnvMode, envMode);
  }

  // Record or execute a command
  private cmd(fn: () => void): void {
    if (this.state.recordingList >= 0) {
      this.state.currentRecording.push({ fn });
      if (this.state.recordingMode === GL_COMPILE_AND_EXECUTE) {
        fn();
        this.uniformsDirty = true;
      }
    } else {
      fn();
      this.uniformsDirty = true;
    }
  }

  // Public GL API methods

  matrixModeSet(mode: number): void { this.cmd(() => { this.state.matrixMode = mode; }); }

  loadIdentity(): void { this.cmd(() => { this.currentMatrix = mat4Identity(); }); }

  pushMatrix(): void {
    this.cmd(() => {
      const stack = this.state.matrixMode === GL_PROJECTION ? this.state.projectionStack : this.state.modelviewStack;
      stack.push(new Float32Array(stack[stack.length - 1]));
    });
  }

  popMatrix(): void {
    this.cmd(() => {
      const stack = this.state.matrixMode === GL_PROJECTION ? this.state.projectionStack : this.state.modelviewStack;
      if (stack.length > 1) stack.pop();
    });
  }

  translatef(x: number, y: number, z: number): void {
    this.cmd(() => { this.currentMatrix = mat4Translate(this.currentMatrix, x, y, z); });
  }

  rotatef(angle: number, x: number, y: number, z: number): void {
    this.cmd(() => { this.currentMatrix = mat4Rotate(this.currentMatrix, angle, x, y, z); });
  }

  scalef(x: number, y: number, z: number): void {
    this.cmd(() => { this.currentMatrix = mat4Scale(this.currentMatrix, x, y, z); });
  }

  perspective(fovy: number, aspect: number, zNear: number, zFar: number): void {
    this.cmd(() => {
      this.currentMatrix = mat4Multiply(this.currentMatrix, mat4Perspective(fovy, aspect, zNear, zFar));
    });
  }

  ortho2D(left: number, right: number, bottom: number, top: number): void {
    this.cmd(() => {
      this.currentMatrix = mat4Multiply(this.currentMatrix, mat4Ortho(left, right, bottom, top, -1, 1));
    });
  }

  lookAt(eyeX: number, eyeY: number, eyeZ: number,
         centerX: number, centerY: number, centerZ: number,
         upX: number, upY: number, upZ: number): void {
    this.cmd(() => {
      this.currentMatrix = mat4Multiply(this.currentMatrix, mat4LookAt(eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ));
    });
  }

  viewport(x: number, y: number, w: number, h: number): void {
    this.cmd(() => {
      this.state.viewport = [x, y, w, h];
      this.set('viewport', () => this.gl.viewport(x, y, w, h));
    });
  }

  scissor(x: number, y: number, w: number, h: number): void {
    this.cmd(() => this.set('scissor', () => this.gl.scissor(x, y, w, h)));
  }

  enable(cap: number): void {
    this.cmd(() => {
      const gl = this.gl;
      switch (cap) {
        case GL_DEPTH_TEST: this.set('depthTest', () => gl.enable(gl.DEPTH_TEST)); break;
        case GL_CULL_FACE: this.set('cullFace', () => gl.enable(gl.CULL_FACE)); break;
        case GL_BLEND: this.set('blend', () => gl.enable(gl.BLEND)); break;
        case GL_SCISSOR_TEST: this.set('scissorTest', () => gl.enable(gl.SCISSOR_TEST)); break;
        case GL_LIGHTING: this.state.lightingEnabled = true; break;
        case GL_LIGHT0: this.state.light0Enabled = true; break;
        case GL_LIGHT1: this.state.light1Enabled = true; break;
        case GL_TEXTURE_2D: this.state.textureEnabled = true; break;
        case GL_NORMALIZE: break; // handled in shader
        case GL_COLOR_MATERIAL: this.state.colorMaterialEnabled = true; break;
        case GL_AUTO_NORMAL: this.state.autoNormalEnabled = true; break;
        case GL_MAP2_VERTEX_3: case GL_MAP2_VERTEX_4: case GL_MAP2_NORMAL: break; // tracked via evalMaps
      }
    });
  }

  disable(cap: number): void {
    this.cmd(() => {
      const gl = this.gl;
      switch (cap) {
        case GL_DEPTH_TEST: this.set('depthTest', () => gl.disable(gl.DEPTH_TEST)); break;
        case GL_CULL_FACE: this.set('cullFace', () => gl.disable(gl.CULL_FACE)); break;
        case GL_BLEND: this.set('blend', () => gl.disable(gl.BLEND)); break;
        case GL_SCISSOR_TEST: this.set('scissorTest', () => gl.disable(gl.SCISSOR_TEST)); break;
        case GL_LIGHTING: this.state.lightingEnabled = false; break;
        case GL_LIGHT0: this.state.light0Enabled = false; break;
        case GL_LIGHT1: this.state.light1Enabled = false; break;
        case GL_TEXTURE_2D: this.state.textureEnabled = false; break;
        case GL_NORMALIZE: break;
        case GL_COLOR_MATERIAL: this.state.colorMaterialEnabled = false; break;
        case GL_AUTO_NORMAL: this.state.autoNormalEnabled = false; break;
        case GL_MAP2_VERTEX_3: case GL_MAP2_VERTEX_4: case GL_MAP2_NORMAL: break;
      }
    });
  }

  cullFace(mode: number): void {
    this.cmd(() => {
      const face = mode === GL_FRONT ? this.gl.FRONT : mode === GL_FRONT_AND_BACK ? this.gl.FRONT_AND_BACK : this.gl.BACK;
      this.set('culledFace', () => this.gl.cullFace(face));
    });
  }

  frontFace(mode: number): void {
    this.cmd(() => this.set('frontFace', () => this.gl.frontFace(mode === GL_CW ? this.gl.CW : this.gl.CCW)));
  }

  shadeModel(mode: number): void {
    this.cmd(() => { this._shadeModel = mode; });
  }

  colorMask(r: boolean, g: boolean, b: boolean, a: boolean): void {
    this.cmd(() => this.set('colorMask', () => this.gl.colorMask(r, g, b, a)));
  }

  depthMask(flag: boolean): void {
    this.cmd(() => this.set('depthMask', () => this.gl.depthMask(flag)));
  }

  stencilMask(mask: number): void {
    this.cmd(() => this.set('stencilMask', () => this.gl.stencilMask(mask)));
  }

  stencilFunc(func: number, ref: number, mask: number): void {
    this.cmd(() => this.set('stencilFunc', () => this.gl.stencilFunc(func, ref, mask)));
  }

  stencilOp(fail: number, zfail: number, zpass: number): void {
    this.cmd(() => this.set('stencilOp', () => this.gl.stencilOp(fail, zfail, zpass)));
  }

  clearStencil(s: number): void {
    this.cmd(() => this.set('clearStencil', () => this.gl.clearStencil(s)));
  }

  polygonOffset(factor: number, units: number): void {
    this.cmd(() => this.set('polygonOffset', () => this.gl.polygonOffset(factor, units)));
  }

  blendFunc(sfactor: number, dfactor: number): void {
    this.cmd(() => {
      this.set('blendFunc', () => this.gl.blendFunc(this.mapBlendFactor(sfactor), this.mapBlendFactor(dfactor)));
    });
  }

  private mapBlendFactor(f: number): number {
    const gl = this.gl;
    switch (f) {
      case 0: return gl.ZERO;
      case 1: return gl.ONE;
      case GL_SRC_ALPHA: return gl.SRC_ALPHA;
      case GL_ONE_MINUS_SRC_ALPHA: return gl.ONE_MINUS_SRC_ALPHA;
      default: return gl.ONE;
    }
  }

  clear(mask: number): void {
    this.cmd(() => {
      let bits = 0;
      if (mask & GL_COLOR_BUFFER_BIT) bits |= this.gl.COLOR_BUFFER_BIT;
      if (mask & GL_DEPTH_BUFFER_BIT) bits |= this.gl.DEPTH_BUFFER_BIT;
      this.gl.clear(bits);
    });
  }

  clearDepth(d: number): void {
    this.cmd(() => this.set('clearDepth', () => this.gl.clearDepth(d)));
  }

  clearColor(r: number, g: number, b: number, a: number): void {
    this.cmd(() => this.set('clearColor', () => this.gl.clearColor(r, g, b, a)));
  }

  depthFunc(func: number): void {
    this.cmd(() => {
      const gl = this.gl;
      const map: Record<number, number> = {
        0x0200: gl.NEVER, 0x0201: gl.LESS, 0x0202: gl.EQUAL, 0x0203: gl.LEQUAL,
        0x0204: gl.GREATER, 0x0205: gl.NOTEQUAL, 0x0206: gl.GEQUAL, 0x0207: gl.ALWAYS,
      };
      this.set('depthFunc', () => gl.depthFunc(map[func] ?? gl.LESS));
    });
  }

  ortho(left: number, right: number, bottom: number, top: number, zNear: number, zFar: number): void {
    this.cmd(() => {
      this.currentMatrix = mat4Multiply(this.currentMatrix, mat4Ortho(left, right, bottom, top, zNear, zFar));
    });
  }

  frustum(left: number, right: number, bottom: number, top: number, zNear: number, zFar: number): void {
    this.cmd(() => {
      this.currentMatrix = mat4Multiply(this.currentMatrix, mat4Frustum(left, right, bottom, top, zNear, zFar));
    });
  }

  hint(target: number, mode: number): void {
    this.cmd(() => {
      // WebGL only supports GL_GENERATE_MIPMAP_HINT (0x8192)
      if (target === 0x8192) {
        const glMode = mode === 0x1101 /* GL_FASTEST */ ? this.gl.FASTEST
          : mode === 0x1102 /* GL_NICEST */ ? this.gl.NICEST : this.gl.DONT_CARE;
        this.gl.hint(this.gl.GENERATE_MIPMAP_HINT, glMode);
      }
      // Other hints (GL_PERSPECTIVE_CORRECTION_HINT, GL_POINT_SMOOTH_HINT, etc.) not supported in WebGL
    });
  }

  private _polygonFrontMode = GL_FILL;
  private _polygonBackMode = GL_FILL;
  polygonMode(face: number, mode: number): void {
    this.cmd(() => {
      // WebGL doesn't support glPolygonMode — store for reference but can't apply
      if (face === GL_FRONT || face === GL_FRONT_AND_BACK) this._polygonFrontMode = mode;
      if (face === GL_BACK || face === GL_FRONT_AND_BACK) this._polygonBackMode = mode;
      // GL_LINE (0x1B01) wireframe not possible in WebGL; GL_FILL is always used
    });
  }
  pixelStorei(pname: number, param: number): void {
    this.cmd(() => {
      // Map GL1.x pname to WebGL — only UNPACK_ALIGNMENT relevant
      if (pname === 0x0CF5) this.set('unpackAlignment', () => this.gl.pixelStorei(this.gl.UNPACK_ALIGNMENT, param));
    });
  }

  // Lighting
  lightfv(light: number, pname: number, params: Float32Array): void {
    this.cmd(() => {
      const ls = light === GL_LIGHT0 ? this.state.light0 : this.state.light1;
      if (pname === GL_POSITION) {
        // Transform position by current modelview
        const p = params;
        const mv = this.modelview;
        const ep = new Float32Array(4);
        for (let i = 0; i < 4; i++) {
          ep[i] = mv[i] * p[0] + mv[4 + i] * p[1] + mv[8 + i] * p[2] + mv[12 + i] * p[3];
        }
        ls.position = ep;
      } else if (pname === GL_AMBIENT) {
        ls.ambient = new Float32Array(params);
      } else if (pname === GL_DIFFUSE) {
        ls.diffuse = new Float32Array(params);
      } else if (pname === GL_SPECULAR) {
        // ignore specular for now
      } else if (pname === GL_AMBIENT_AND_DIFFUSE) {
        ls.ambient = new Float32Array(params);
        ls.diffuse = new Float32Array(params);
      }
    });
  }

  lightModelfv(pname: number, params: Float32Array): void {
    this.cmd(() => {
      if (pname === GL_LIGHT_MODEL_AMBIENT) {
        this.state.lightModelAmbient = new Float32Array(params);
      }
    });
  }

  lightModeli(pname: number, param: number): void {
    this.cmd(() => {
      if (pname === GL_LIGHT_MODEL_TWO_SIDE) {
        this._lightModelTwoSide = param !== 0;
      }
    });
  }

  texEnvi(_target: number, pname: number, param: number): void {
    this.cmd(() => {
      if (pname === GL_TEXTURE_ENV_MODE) this.state.texEnvMode = param;
    });
  }

  // Textures
  genTextures(n: number): number[] {
    const ids: number[] = [];
    for (let i = 0; i < n; i++) {
      const tex = this.gl.createTexture()!;
      const id = this.state.objects.nextTexId++;
      this.state.objects.textures.set(id, tex);
      ids.push(id);
    }
    return ids;
  }

  deleteTextures(ids: number[]): void {
    for (const id of ids) {
      const tex = this.state.objects.textures.get(id);
      if (tex) { this.gl.deleteTexture(tex); this.state.objects.textures.delete(id); }
    }
  }

  bindTexture(_target: number, id: number): void {
    this.cmd(() => {
      const { textures } = this.state.objects;
      this.set('texture', () => this.gl.bindTexture(this.gl.TEXTURE_2D, textures.get(id) ?? null));
    });
  }

  texParameteri(_target: number, pname: number, param: number): void {
    this.cmd(() => {
      const gl = this.gl;
      const glPname = pname === GL_TEXTURE_MAG_FILTER ? gl.TEXTURE_MAG_FILTER :
                      pname === GL_TEXTURE_MIN_FILTER ? gl.TEXTURE_MIN_FILTER :
                      pname === GL_TEXTURE_WRAP_S ? gl.TEXTURE_WRAP_S :
                      pname === GL_TEXTURE_WRAP_T ? gl.TEXTURE_WRAP_T : 0;
      if (!glPname) return;
      let glParam: number;
      switch (param) {
        case GL_NEAREST: glParam = gl.LINEAR; break; // Force linear filtering for anti-aliased textures
        case GL_LINEAR: glParam = gl.LINEAR; break;
        case GL_NEAREST_MIPMAP_NEAREST: glParam = gl.LINEAR_MIPMAP_LINEAR; break;
        case GL_LINEAR_MIPMAP_NEAREST: glParam = gl.LINEAR_MIPMAP_LINEAR; break;
        case GL_NEAREST_MIPMAP_LINEAR: glParam = gl.LINEAR_MIPMAP_LINEAR; break;
        case GL_LINEAR_MIPMAP_LINEAR: glParam = gl.LINEAR_MIPMAP_LINEAR; break;
        case GL_REPEAT: glParam = gl.REPEAT; break;
        case GL_CLAMP: case GL_CLAMP_TO_EDGE: glParam = gl.CLAMP_TO_EDGE; break;
        default: glParam = param; break;
      }
      gl.texParameteri(gl.TEXTURE_2D, glPname, glParam);
    });
  }

  // Normalize a GL1.x (format, internalFormat, pixels) tuple into something
  // WebGL2 accepts. WebGL2 has no GL_BGR / GL_BGRA upload format, so we
  // swizzle the pixel buffer in place and report RGB / RGBA to the driver.
  private normalizeTexUpload(format: number, internalFormat: number, pixels: Uint8Array | null):
      { glFormat: number; glInternal: number; pixels: Uint8Array | null } {
    const gl = this.gl;
    let glFormat: number;
    let glInternal: number;
    let outPixels = pixels;

    if (format === GL_BGRA || internalFormat === GL_BGRA) {
      // Swizzle B,G,R,A -> R,G,B,A
      if (pixels) {
        const swz = new Uint8Array(pixels.length);
        for (let i = 0; i + 3 < pixels.length; i += 4) {
          swz[i] = pixels[i + 2];
          swz[i + 1] = pixels[i + 1];
          swz[i + 2] = pixels[i];
          swz[i + 3] = pixels[i + 3];
        }
        outPixels = swz;
      }
      glFormat = gl.RGBA; glInternal = gl.RGBA;
    } else if (format === GL_BGR || internalFormat === GL_BGR) {
      if (pixels) {
        const swz = new Uint8Array(pixels.length);
        for (let i = 0; i + 2 < pixels.length; i += 3) {
          swz[i] = pixels[i + 2];
          swz[i + 1] = pixels[i + 1];
          swz[i + 2] = pixels[i];
        }
        outPixels = swz;
      }
      glFormat = gl.RGB; glInternal = gl.RGB;
    } else if (format === GL_RGBA || internalFormat === GL_RGBA || internalFormat === 4) {
      glFormat = gl.RGBA; glInternal = gl.RGBA;
    } else if (format === GL_RGB || internalFormat === GL_RGB || internalFormat === 3) {
      glFormat = gl.RGB; glInternal = gl.RGB;
    } else if (format === GL_LUMINANCE || internalFormat === GL_LUMINANCE || internalFormat === 1) {
      glFormat = gl.LUMINANCE; glInternal = gl.LUMINANCE;
    } else if (format === GL_LUMINANCE_ALPHA || internalFormat === GL_LUMINANCE_ALPHA || internalFormat === 2) {
      glFormat = gl.LUMINANCE_ALPHA; glInternal = gl.LUMINANCE_ALPHA;
    } else {
      glFormat = gl.RGBA; glInternal = gl.RGBA;
    }
    return { glFormat, glInternal, pixels: outPixels };
  }

  texImage2D(target: number, level: number, internalFormat: number,
             width: number, height: number, border: number,
             format: number, type: number, pixels: Uint8Array | null): void {
    this.cmd(() => {
      const gl = this.gl;
      const norm = this.normalizeTexUpload(format, internalFormat, pixels);
      gl.texImage2D(gl.TEXTURE_2D, level, norm.glInternal, width, height, border, norm.glFormat, gl.UNSIGNED_BYTE, norm.pixels);
      // Auto-generate mipmaps for the base level so textures uploaded with
      // only level 0 still satisfy WebGL2's mipmap-completeness rule when
      // the caller leaves the default mipmap-requiring MIN_FILTER in place.
      if (level === 0 && width > 0 && height > 0 && norm.pixels) {
        gl.generateMipmap(gl.TEXTURE_2D);
      }
    });
  }

  build2DMipmaps(target: number, internalFormat: number,
                 width: number, height: number,
                 format: number, type: number, pixels: Uint8Array | null): void {
    this.cmd(() => {
      const gl = this.gl;
      const norm = this.normalizeTexUpload(format, internalFormat, pixels);
      gl.texImage2D(gl.TEXTURE_2D, 0, norm.glInternal, width, height, 0, norm.glFormat, gl.UNSIGNED_BYTE, norm.pixels);
      gl.generateMipmap(gl.TEXTURE_2D);
    });
  }

  // Immediate mode
  begin(mode: number): void {
    this.beginMode = mode;
    this.imCount = 0;
  }

  private ensureImCapacity(needed: number): void {
    if (needed <= this.imCapacity) return;
    let cap = this.imCapacity;
    while (cap < needed) cap *= 2;
    const p = new Float32Array(cap * 3); p.set(this.imPos.subarray(0, this.imCount * 3)); this.imPos = p;
    const n = new Float32Array(cap * 3); n.set(this.imNorm.subarray(0, this.imCount * 3)); this.imNorm = n;
    const c = new Float32Array(cap * 4); c.set(this.imCol.subarray(0, this.imCount * 4)); this.imCol = c;
    const t = new Float32Array(cap * 2); t.set(this.imTc.subarray(0, this.imCount * 2)); this.imTc = t;
    this.imCapacity = cap;
  }

  end(): void {
    if (this.beginMode < 0) return;
    const mode = this.beginMode;
    const count = this.imCount;
    // Snapshot into compact typed arrays for the cmd closure
    const positions = this.imPos.slice(0, count * 3);
    const normals = this.imNorm.slice(0, count * 3);
    const colors = this.imCol.slice(0, count * 4);
    const texCoords = this.imTc.slice(0, count * 2);
    this.beginMode = -1;

    this.cmd(() => {
      this.flushImmediate(mode, positions, normals, colors, texCoords);
    });
  }

  private flushImmediate(mode: number, positions: Float32Array, normals: Float32Array, colors: Float32Array, texCoords: Float32Array): void {
    const gl = this.gl;
    const vertCount = positions.length / 3;
    if (vertCount === 0) return;

    this.syncUniforms();

    // Upload data
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, normals, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tcBuf);
    gl.bufferData(gl.ARRAY_BUFFER, texCoords, gl.DYNAMIC_DRAW);

    this.drawCount++;
    if (mode === GL_QUADS) {
      const quadCount = Math.floor(vertCount / 4);
      const indices = new Uint16Array(quadCount * 6);
      for (let i = 0; i < quadCount; i++) {
        const base = i * 4;
        indices[i * 6] = base; indices[i * 6 + 1] = base + 1; indices[i * 6 + 2] = base + 2;
        indices[i * 6 + 3] = base; indices[i * 6 + 4] = base + 2; indices[i * 6 + 5] = base + 3;
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.eboBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.DYNAMIC_DRAW);
      gl.drawElements(gl.TRIANGLES, quadCount * 6, gl.UNSIGNED_SHORT, 0);
    } else if (mode === GL_QUAD_STRIP) {
      const quadCount = Math.floor((vertCount - 2) / 2);
      const indices = new Uint16Array(quadCount * 6);
      for (let i = 0; i < quadCount; i++) {
        const base = i * 2;
        indices[i * 6]     = base;     indices[i * 6 + 1] = base + 1; indices[i * 6 + 2] = base + 3;
        indices[i * 6 + 3] = base;     indices[i * 6 + 4] = base + 3; indices[i * 6 + 5] = base + 2;
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.eboBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.DYNAMIC_DRAW);
      gl.drawElements(gl.TRIANGLES, quadCount * 6, gl.UNSIGNED_SHORT, 0);
    } else if (mode === GL_POLYGON) {
      // Triangle fan
      gl.drawArrays(gl.TRIANGLE_FAN, 0, vertCount);
    } else {
      const glMode = mode === GL_TRIANGLES ? gl.TRIANGLES :
                     mode === GL_TRIANGLE_STRIP ? gl.TRIANGLE_STRIP :
                     mode === GL_TRIANGLE_FAN ? gl.TRIANGLE_FAN :
                     mode === GL_LINES ? gl.LINES :
                     mode === GL_LINE_STRIP ? gl.LINE_STRIP :
                     mode === GL_POINTS ? gl.POINTS : gl.TRIANGLES;
      gl.drawArrays(glMode, 0, vertCount);
    }
  }

  vertex3f(x: number, y: number, z: number): void {
    const i = this.imCount;
    this.ensureImCapacity(i + 1);
    const p3 = i * 3, p4 = i * 4, p2 = i * 2;
    this.imPos[p3] = x; this.imPos[p3 + 1] = y; this.imPos[p3 + 2] = z;
    this.imNorm[p3] = this.state.curNormal[0]; this.imNorm[p3 + 1] = this.state.curNormal[1]; this.imNorm[p3 + 2] = this.state.curNormal[2];
    this.imCol[p4] = this.state.curColor[0]; this.imCol[p4 + 1] = this.state.curColor[1]; this.imCol[p4 + 2] = this.state.curColor[2]; this.imCol[p4 + 3] = this.state.curColor[3];
    this.imTc[p2] = this.state.curTexCoord[0]; this.imTc[p2 + 1] = this.state.curTexCoord[1];
    this.imCount = i + 1;
  }

  vertex2f(x: number, y: number): void { this.vertex3f(x, y, 0); }

  normal3f(x: number, y: number, z: number): void {
    this.state.curNormal[0] = x; this.state.curNormal[1] = y; this.state.curNormal[2] = z;
  }

  color3f(r: number, g: number, b: number): void {
    this.state.curColor[0] = r; this.state.curColor[1] = g; this.state.curColor[2] = b; this.state.curColor[3] = 1;
    // Mirror into the material so legacy apps that use glColor without
    // explicitly enabling GL_COLOR_MATERIAL still get a colored material.
    this.state.matAmbient = new Float32Array([r, g, b, 1]);
    this.state.matDiffuse = new Float32Array([r, g, b, 1]);
  }

  color4f(r: number, g: number, b: number, a: number): void {
    this.state.curColor[0] = r; this.state.curColor[1] = g; this.state.curColor[2] = b; this.state.curColor[3] = a;
    this.state.matAmbient = new Float32Array([r, g, b, a]);
    this.state.matDiffuse = new Float32Array([r, g, b, a]);
  }

  texCoord2f(s: number, t: number): void {
    this.state.curTexCoord[0] = s; this.state.curTexCoord[1] = t;
  }

  // Display lists
  newList(list: number, mode: number): void {
    this.state.recordingList = list;
    this.state.recordingMode = mode;
    this.state.currentRecording = [];
  }

  endList(): void {
    if (this.state.recordingList >= 0) {
      this.state.objects.displayLists.set(this.state.recordingList, this.state.currentRecording);
      this.state.recordingList = -1;
      this.state.currentRecording = [];
    }
  }

  callList(list: number): void {
    this.cmd(() => {
      const entries = this.state.objects.displayLists.get(list);
      if (entries) {
        for (const e of entries) e.fn();
      }
    });
  }

  isList(list: number): boolean {
    return this.state.objects.displayLists.has(list);
  }

  deleteLists(list: number, range: number): void {
    for (let i = 0; i < range; i++) this.state.objects.displayLists.delete(list + i);
  }

  // Material — drives the lighting equation when GL_COLOR_MATERIAL is off.
  // GL_AMBIENT=0x1200, GL_DIFFUSE=0x1201, GL_SPECULAR=0x1202,
  // GL_EMISSION=0x1600, GL_SHININESS=0x1601, GL_AMBIENT_AND_DIFFUSE=0x1602
  materialfv(_face: number, pname: number, params: Float32Array): void {
    this.cmd(() => {
      const v = new Float32Array(params);
      switch (pname) {
        case 0x1200: this.state.matAmbient = v; break;
        case 0x1201: this.state.matDiffuse = v; break;
        case 0x1202: /* specular — not implemented */ break;
        case 0x1600: this.state.matEmission = v; break;
        case 0x1602: this.state.matAmbient = v; this.state.matDiffuse = new Float32Array(params); break;
      }
    });
  }

  materialf(_face: number, pname: number, param: number): void {
    this.cmd(() => {
      if (pname === 0x1601) {
        this._shininess = Math.max(0, Math.min(128, param));
      }
    });
  }

  // Evaluators

  map2f(target: number, u1: number, u2: number, ustride: number, uorder: number,
        v1: number, v2: number, vstride: number, vorder: number, points: Float32Array): void {
    this.cmd(() => {
      this.state.evalMaps.set(target, { u1, u2, ustride, uorder, v1, v2, vstride, vorder, points: new Float32Array(points) });
    });
  }

  mapGrid2f(un: number, u1: number, u2: number, vn: number, v1: number, v2: number): void {
    this.cmd(() => {
      this.state.evalGridUn = un; this.state.evalGridU1 = u1; this.state.evalGridU2 = u2;
      this.state.evalGridVn = vn; this.state.evalGridV1 = v1; this.state.evalGridV2 = v2;
    });
  }

  evalMesh2(mode: number, i1: number, i2: number, j1: number, j2: number): void {
    this.cmd(() => {
      const vertMap = this.state.evalMaps.get(GL_MAP2_VERTEX_3) || this.state.evalMaps.get(GL_MAP2_VERTEX_4);
      const normMap = this.state.evalMaps.get(GL_MAP2_NORMAL);
      if (!vertMap) return;

      const vSize = this.state.evalMaps.has(GL_MAP2_VERTEX_4) ? 4 : 3;
      const du = (this.state.evalGridU2 - this.state.evalGridU1) / this.state.evalGridUn;
      const dv = (this.state.evalGridV2 - this.state.evalGridV1) / this.state.evalGridVn;

      const evalPoint = (map: typeof vertMap, u: number, v: number, size: number): number[] => {
        const { u1: mu1, u2: mu2, uorder, v1: mv1, v2: mv2, vorder, points, ustride, vstride } = map;
        const s = mu2 !== mu1 ? (u - mu1) / (mu2 - mu1) : 0;
        const t = mv2 !== mv1 ? (v - mv1) / (mv2 - mv1) : 0;
        const result = new Array(size).fill(0);
        for (let j = 0; j < vorder; j++) {
          const bv = bernstein(j, vorder - 1, t);
          for (let i = 0; i < uorder; i++) {
            const bu = bernstein(i, uorder - 1, s);
            const w = bu * bv;
            const base = j * vstride + i * ustride;
            for (let k = 0; k < size; k++) result[k] += points[base + k] * w;
          }
        }
        return result;
      };

      // Compute auto-normal via cross product of partial derivatives (finite differences)
      const computeAutoNormal = (u: number, v: number): [number, number, number] => {
        const eps = 0.001;
        const p = evalPoint(vertMap, u, v, 3);
        const pu = evalPoint(vertMap, u + eps, v, 3);
        const pv = evalPoint(vertMap, u, v + eps, 3);
        const dPdu = [pu[0] - p[0], pu[1] - p[1], pu[2] - p[2]];
        const dPdv = [pv[0] - p[0], pv[1] - p[1], pv[2] - p[2]];
        // cross product dPdu × dPdv
        let nx = dPdu[1] * dPdv[2] - dPdu[2] * dPdv[1];
        let ny = dPdu[2] * dPdv[0] - dPdu[0] * dPdv[2];
        let nz = dPdu[0] * dPdv[1] - dPdu[1] * dPdv[0];
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (len > 1e-10) { nx /= len; ny /= len; nz /= len; }
        return [nx, ny, nz];
      };

      const useAutoNormal = this.state.autoNormalEnabled && !normMap;

      for (let j = j1; j < j2; j++) {
        const v0 = this.state.evalGridV1 + j * dv;
        const v1 = this.state.evalGridV1 + (j + 1) * dv;
        if (mode === 0x1B02) { // GL_FILL
          this.begin(GL_TRIANGLE_STRIP);
          for (let i = i1; i <= i2; i++) {
            const u = this.state.evalGridU1 + i * du;
            // Vertex at (u, v0)
            if (normMap) {
              const n = evalPoint(normMap, u, v0, 3);
              this.normal3f(n[0], n[1], n[2]);
            } else if (useAutoNormal) {
              const [nx, ny, nz] = computeAutoNormal(u, v0);
              this.normal3f(nx, ny, nz);
            }
            const p0 = evalPoint(vertMap, u, v0, vSize);
            this.vertex3f(p0[0], p0[1], p0[2]);
            // Vertex at (u, v1)
            if (normMap) {
              const n = evalPoint(normMap, u, v1, 3);
              this.normal3f(n[0], n[1], n[2]);
            } else if (useAutoNormal) {
              const [nx, ny, nz] = computeAutoNormal(u, v1);
              this.normal3f(nx, ny, nz);
            }
            const p1 = evalPoint(vertMap, u, v1, vSize);
            this.vertex3f(p1[0], p1[1], p1[2]);
          }
          this.end();
        } else {
          this.begin(GL_LINE_STRIP);
          for (let i = i1; i <= i2; i++) {
            const u = this.state.evalGridU1 + i * du;
            const p = evalPoint(vertMap, u, v0, vSize);
            this.vertex3f(p[0], p[1], p[2]);
          }
          this.end();
        }
      }
    });
  }

  // glGetString
  getString(name: number): string {
    switch (name) {
      case GL_VENDOR: return 'WebGL Emulator';
      case GL_RENDERER: return 'GL1Context';
      case GL_VERSION: return '1.1.0';
      case GL_EXTENSIONS: return '';
      default: return '';
    }
  }

  // glGetIntegerv
  getIntegerv(pname: number): number {
    switch (pname) {
      case GL_MAX_TEXTURE_SIZE: return 4096;
      case GL_MAX_LIGHTS: return 2;
      default: return 0;
    }
  }

  /** Left, bottom, width and height */
  getViewport(): [number, number, number, number] { return [...this.state.viewport]; }

  // Return the current projection or modelview matrix as a 16-entry Float32Array (column-major).
  getMatrix(pname: number): Float32Array | null {
    // GL_MODELVIEW_MATRIX=0x0BA6, GL_PROJECTION_MATRIX=0x0BA7
    if (pname === 0x0BA6) return this.modelview;
    if (pname === 0x0BA7) return this.projection;
    return null;
  }

  getTexEnviv(pname: number): number {
    if (pname === GL_TEXTURE_ENV_MODE) return this.state.texEnvMode;
    return 0;
  }

  // Vertex array API
  enableClientState(cap: number): void {
    if (cap === GL_VERTEX_ARRAY) this.state.vertexArrayEnabled = true;
    else if (cap === GL_NORMAL_ARRAY) this.state.normalArrayEnabled = true;
  }

  disableClientState(cap: number): void {
    if (cap === GL_VERTEX_ARRAY) this.state.vertexArrayEnabled = false;
    else if (cap === GL_NORMAL_ARRAY) this.state.normalArrayEnabled = false;
  }

  vertexPointer(size: number, _type: number, stride: number, data: Float32Array): void {
    this.state.vertexArraySize = size;
    this.state.vertexArrayStride = stride;
    this.state.vertexArrayData = new Float32Array(data);
  }

  normalPointer(_type: number, stride: number, data: Float32Array): void {
    this.state.normalArrayStride = stride;
    this.state.normalArrayData = new Float32Array(data);
  }

  drawElements(mode: number, count: number, indices: Uint16Array | Uint32Array): void {
    // Snapshot arrays now since emulator memory may change
    const vaEnabled = this.state.vertexArrayEnabled;
    const naEnabled = this.state.normalArrayEnabled;
    const vData = this.state.vertexArrayData;
    const nData = this.state.normalArrayData;
    const vSize = this.state.vertexArraySize;
    const vStride = this.state.vertexArrayStride ? this.state.vertexArrayStride / 4 : vSize;
    const nStride = this.state.normalArrayStride ? this.state.normalArrayStride / 4 : 3;
    const cc = [...this.state.curColor];
    const cn = [...this.state.curNormal];
    const idxCopy = new Uint32Array(indices);

    this.cmd(() => {
      const positions = new Float32Array(count * 3);
      const normals = new Float32Array(count * 3);
      const colors = new Float32Array(count * 4);
      const texCoords = new Float32Array(count * 2);

      for (let i = 0; i < count; i++) {
        const idx = idxCopy[i];
        if (vaEnabled && vData) {
          const off = idx * vStride;
          positions[i * 3] = vData[off];
          positions[i * 3 + 1] = vData[off + 1];
          positions[i * 3 + 2] = vSize >= 3 ? vData[off + 2] : 0;
        }
        if (naEnabled && nData) {
          const off = idx * nStride;
          normals[i * 3] = nData[off];
          normals[i * 3 + 1] = nData[off + 1];
          normals[i * 3 + 2] = nData[off + 2];
        } else {
          normals[i * 3] = cn[0];
          normals[i * 3 + 1] = cn[1];
          normals[i * 3 + 2] = cn[2];
        }
        colors[i * 4] = cc[0];
        colors[i * 4 + 1] = cc[1];
        colors[i * 4 + 2] = cc[2];
        colors[i * 4 + 3] = cc[3];
      }

      this.flushImmediate(mode, positions, normals, colors, texCoords);
    });
  }

  flush(): void { this.gl.flush(); }
  finish(): void { this.gl.finish(); }
}
