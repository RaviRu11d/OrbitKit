/**
 * WebGL2 renderer for downsampled FITS previews.
 *
 * Float samples are uploaded once per image as an R32F texture; a
 * full-screen quad then stretches and colorizes them in the fragment
 * shader. FITS row 0 is the bottom of the image, texture v = 0 maps to
 * clip y = -1 (the canvas bottom), and UNPACK_FLIP_Y_WEBGL stays false,
 * so row 0 lands at the bottom without a CPU flip.
 */

import type { StretchMode } from "../utils/stretch";

const VERTEX_SOURCE = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SOURCE = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 v_uv;
out vec4 out_color;
uniform sampler2D u_data;
uniform sampler2D u_lut;
uniform float u_vmin;
uniform float u_vmax;
uniform int u_stretch;
uniform int u_invert;
void main() {
  float v = texture(u_data, v_uv).r;
  if (isnan(v) || isinf(v)) { out_color = vec4(0.0); return; }
  float u;
  if (u_vmax <= u_vmin) {
    u = 0.5;
  } else {
    float t = clamp((v - u_vmin) / (u_vmax - u_vmin), 0.0, 1.0);
    if (u_stretch == 1) u = sqrt(t);
    else if (u_stretch == 2) u = log(1.0 + 1000.0 * t) / log(1001.0);
    else if (u_stretch == 3) u = asinh(t / 0.1) / asinh(10.0);
    else u = t;
  }
  if (u_invert != 0) u = 1.0 - u;
  float x = (floor(clamp(u, 0.0, 1.0) * 255.0 + 0.5) + 0.5) / 256.0;
  out_color = texture(u_lut, vec2(x, 0.5));
}
`;

/** Shader branch ids; 0 is linear. */
const STRETCH_IDS: Record<StretchMode, number> = { linear: 0, sqrt: 1, log: 2, asinh: 3 };

type Uniforms = Record<
  "vmin" | "vmax" | "stretch" | "invert",
  WebGLUniformLocation | null
>;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

/**
 * Binds and uploads a texture with NEAREST filtering, CLAMP_TO_EDGE
 * wrapping, and UNPACK_FLIP_Y_WEBGL off (row 0 stays at v = 0).
 */
function upload(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture | null,
  internalFormat: number,
  width: number,
  height: number,
  format: number,
  type: number,
  data: ArrayBufferView,
): void {
  if (!texture) return;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, data);
}

export class WebGL2ImageRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private dataTexture: WebGLTexture | null = null;
  private lutTexture: WebGLTexture | null = null;
  private uniforms: Uniforms = { vmin: null, vmax: null, stretch: null, invert: null };
  private data: Float32Array | null = null;
  private width = 0;
  private height = 0;
  private lut: Uint8Array | null = null;
  private lost = false;

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    canvas.addEventListener("webglcontextlost", this.handleLost);
    canvas.addEventListener("webglcontextrestored", this.handleRestored);
    if (!this.init()) throw new Error("WebGL2 setup failed");
  }

  /** Returns a renderer, or null when WebGL2 is unavailable. Never throws. */
  static create(canvas: HTMLCanvasElement): WebGL2ImageRenderer | null {
    try {
      const gl = canvas.getContext("webgl2", { alpha: true, antialias: false });
      return gl ? new WebGL2ImageRenderer(canvas, gl) : null;
    } catch {
      return null;
    }
  }

  /** Uploads the float samples; call once per new preview image. */
  setData(width: number, height: number, data: Float32Array): void {
    this.width = width;
    this.height = height;
    this.data = data;
    if (!this.lost) this.uploadData();
  }

  /** Uploads a 256 x 1 RGBA colormap lookup table. */
  setColormap(lut: Uint8Array): void {
    this.lut = lut;
    if (!this.lost) this.uploadLut();
  }

  draw(vmin: number, vmax: number, stretch: StretchMode, invert: boolean): void {
    const gl = this.gl;
    if (this.lost || !this.program || !this.vao) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.dataTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTexture);
    gl.uniform1f(this.uniforms.vmin, vmin);
    gl.uniform1f(this.uniforms.vmax, vmax);
    gl.uniform1i(this.uniforms.stretch, STRETCH_IDS[stretch]);
    gl.uniform1i(this.uniforms.invert, invert ? 1 : 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  private handleLost = (event: Event): void => {
    // Keep the canvas restorable instead of letting the context die.
    event.preventDefault();
    this.lost = true;
  };

  private handleRestored = (): void => {
    this.lost = false;
    if (!this.init()) {
      this.lost = true;
      return;
    }
    if (this.data) this.uploadData();
    if (this.lut) this.uploadLut();
  };

  /** Releases GPU resources and the WebGL context before a tab closes. */
  dispose(): void {
    const gl = this.gl;
    this.lost = true;
    this.canvas.removeEventListener("webglcontextlost", this.handleLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleRestored);
    if (this.dataTexture) gl.deleteTexture(this.dataTexture);
    if (this.lutTexture) gl.deleteTexture(this.lutTexture);
    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.program) gl.deleteProgram(this.program);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private uploadData(): void {
    const gl = this.gl;
    if (!this.data) return;
    upload(gl, this.dataTexture, gl.R32F, this.width, this.height, gl.RED, gl.FLOAT, this.data);
  }

  private uploadLut(): void {
    const gl = this.gl;
    if (!this.lut) return;
    upload(gl, this.lutTexture, gl.RGBA, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.lut);
  }

  /** Builds the program, quad, and textures; false if setup failed. */
  private init(): boolean {
    const gl = this.gl;
    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
    if (!vertex || !fragment) {
      if (vertex) gl.deleteShader(vertex);
      if (fragment) gl.deleteShader(fragment);
      return false;
    }
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      return false;
    }
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return false;
    }

    const vao = gl.createVertexArray();
    const quad = gl.createBuffer();
    const dataTexture = gl.createTexture();
    const lutTexture = gl.createTexture();
    if (!vao || !quad || !dataTexture || !lutTexture) return false;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    upload(gl, dataTexture, gl.R32F, 1, 1, gl.RED, gl.FLOAT, new Float32Array([0]));
    upload(gl, lutTexture, gl.RGBA, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));

    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "u_data"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "u_lut"), 1);

    this.program = program;
    this.vao = vao;
    this.dataTexture = dataTexture;
    this.lutTexture = lutTexture;
    this.uniforms = {
      vmin: gl.getUniformLocation(program, "u_vmin"),
      vmax: gl.getUniformLocation(program, "u_vmax"),
      stretch: gl.getUniformLocation(program, "u_stretch"),
      invert: gl.getUniformLocation(program, "u_invert"),
    };
    return true;
  }
}
