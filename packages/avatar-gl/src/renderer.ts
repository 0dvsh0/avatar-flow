/**
 * The one WebGL2 renderer in Avatar Flow (vram-isolation-rules): a full-screen triangle and a face
 * fragment shader. It uploads only clamped {@link AvatarUniforms}; it never allocates more than one
 * texture (the optional portrait) and one vertex buffer.
 */
import { clampUniforms, type AvatarUniforms } from "@avatar-flow/core";
import { VERTEX_SHADER, composeFragment } from "./glsl.js";

export interface PortraitAnchors {
  /** Eye centres in texture UV (y up). */
  leftEye: [number, number];
  rightEye: [number, number];
  /** Mouth centre in texture UV (y up). */
  mouth: [number, number];
}

export const DEFAULT_ANCHORS: PortraitAnchors = { leftEye: [0.39, 0.58], rightEye: [0.61, 0.58], mouth: [0.5, 0.35] };

export interface AvatarRenderer {
  render(uniforms: AvatarUniforms, timeS: number): void;
  setPortrait(image: TexImageSource | null, anchors?: PortraitAnchors): void;
  resize(width: number, height: number): void;
  dispose(): void;
  readonly lost: boolean;
}

export class ShaderError extends Error {
  constructor(
    message: string,
    readonly log: string,
  ) {
    super(message);
  }
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new ShaderError("createShader failed", "");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) ?? "";
    gl.deleteShader(sh);
    throw new ShaderError(`shader compile failed: ${log}`, log);
  }
  return sh;
}

export function createAvatarRenderer(
  canvas: HTMLCanvasElement,
  faceBody: string,
  opts: { transparent?: boolean } = {},
): AvatarRenderer {
  const gl = canvas.getContext("webgl2", {
    alpha: opts.transparent ?? false,
    premultipliedAlpha: false,
    antialias: true,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
    preserveDrawingBuffer: false,
  });
  if (!gl) throw new ShaderError("WebGL2 is not available", "");
  let lost = false;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
  });

  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = compile(gl, gl.FRAGMENT_SHADER, composeFragment(faceBody));
  const prog = gl.createProgram();
  if (!prog) throw new ShaderError("createProgram failed", "");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.bindAttribLocation(prog, 0, "a_pos");
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new ShaderError(`program link failed: ${gl.getProgramInfoLog(prog) ?? ""}`, gl.getProgramInfoLog(prog) ?? "");
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  const vao = gl.createVertexArray();
  const buf = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const loc = (n: string) => gl.getUniformLocation(prog, n);
  const L = {
    time: loc("u_time"),
    res: loc("u_resolution"),
    visemes: loc("u_visemes[0]") ?? loc("u_visemes"),
    emotion: loc("u_emotion[0]") ?? loc("u_emotion"),
    jaw: loc("u_jaw"),
    stretch: loc("u_stretch"),
    width: loc("u_width"),
    gaze: loc("u_gaze"),
    blink: loc("u_blink"),
    glitch: loc("u_glitch"),
    energy: loc("u_energy"),
    listen: loc("u_listen"),
    portrait: loc("u_portrait"),
    hasPortrait: loc("u_hasPortrait"),
    eyes: loc("u_eyes"),
    mouth: loc("u_mouth"),
  };

  let texture: WebGLTexture | null = null;
  let anchors = DEFAULT_ANCHORS;
  if (opts.transparent) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  const renderer: AvatarRenderer = {
    get lost() {
      return lost;
    },
    resize(width, height) {
      const w = Math.max(1, Math.floor(width));
      const h = Math.max(1, Math.floor(height));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    },
    setPortrait(image, a) {
      if (a) anchors = a;
      if (!image) {
        if (texture) gl.deleteTexture(texture);
        texture = null;
        return;
      }
      texture ??= gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    },
    render(raw, timeS) {
      if (lost) return;
      const u = clampUniforms(raw);
      gl.viewport(0, 0, canvas.width, canvas.height);
      if (opts.transparent) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      gl.uniform1f(L.time, Number.isFinite(timeS) ? timeS % 3600 : 0);
      gl.uniform2f(L.res, canvas.width, canvas.height);
      gl.uniform1fv(L.visemes, u.visemes);
      gl.uniform1fv(L.emotion, u.emotion);
      gl.uniform1f(L.jaw, u.jaw);
      gl.uniform1f(L.stretch, u.stretch);
      gl.uniform1f(L.width, u.width);
      gl.uniform2f(L.gaze, u.gazeX, u.gazeY);
      gl.uniform1f(L.blink, u.blink);
      gl.uniform1f(L.glitch, u.glitch);
      gl.uniform1f(L.energy, u.energy);
      gl.uniform1f(L.listen, u.listen);
      gl.uniform4f(L.eyes, anchors.leftEye[0], anchors.leftEye[1], anchors.rightEye[0], anchors.rightEye[1]);
      gl.uniform2f(L.mouth, anchors.mouth[0], anchors.mouth[1]);
      gl.uniform1f(L.hasPortrait, texture ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(L.portrait, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      if (texture) gl.deleteTexture(texture);
      gl.deleteBuffer(buf);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(prog);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
  return renderer;
}
