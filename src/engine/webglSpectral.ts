/**
 * Real-time WebGL2 Digital Image Processing (DIP) Shader Engine.
 * Executes band math (NDVI, NDWI, NIR ratio) and local contrast enhancement (CLAHE approximation)
 * directly on the GPU via GLSL ES 3.00 shaders, with an automatic 2D Canvas fallback.
 */

export type SpectralMode = 'ndvi' | 'ndwi' | 'ratio' | 'clahe' | 'band_r' | 'band_g' | 'band_b' | 'band_nir';

export function parseFormulaToMode(formula: string): SpectralMode {
  const f = formula.replace(/\s+/g, '').toUpperCase();
  if (f.includes('B3') && f.includes('B8') && f.includes('-')) return 'ndwi';
  if (f.includes('GREEN') && f.includes('NIR')) return 'ndwi';
  if ((f === 'B8/B4' || f === 'NIR/RED' || f === 'B8/B3') && !f.includes('-')) return 'ratio';
  if (f === 'B4' || f === 'RED') return 'band_r';
  if (f === 'B3' || f === 'GREEN') return 'band_g';
  if (f === 'B2' || f === 'BLUE') return 'band_b';
  if (f === 'B8' || f === 'NIR') return 'band_nir';
  return 'ndvi';
}

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 1.0 - (a_pos.y * 0.5 + 0.5));
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

uniform sampler2D u_rgb;
uniform sampler2D u_nir;
uniform int u_mode;
uniform float u_clipLimit;
uniform vec2 u_texel;

in vec2 v_uv;
out vec4 fragColor;

vec3 ndviColormap(float v) {
  // Scientific RdYlGn + Deep Water spectral LUT
  if (v < -0.18) {
    float t = clamp((v + 0.65) / 0.47, 0.0, 1.0);
    return mix(vec3(0.03, 0.09, 0.24), vec3(0.07, 0.27, 0.48), t);
  }
  if (v < 0.02) {
    float t = (v + 0.18) / 0.20;
    return mix(vec3(0.45, 0.14, 0.14), vec3(0.76, 0.29, 0.17), t);
  }
  if (v < 0.20) {
    float t = (v - 0.02) / 0.18;
    return mix(vec3(0.76, 0.29, 0.17), vec3(0.92, 0.72, 0.22), t);
  }
  if (v < 0.42) {
    float t = (v - 0.20) / 0.22;
    return mix(vec3(0.92, 0.72, 0.22), vec3(0.45, 0.79, 0.24), t);
  }
  float t = clamp((v - 0.42) / 0.42, 0.0, 1.0);
  return mix(vec3(0.45, 0.79, 0.24), vec3(0.04, 0.48, 0.25), t);
}

vec3 ndwiColormap(float v) {
  if (v < -0.10) {
    float t = clamp((v + 0.6) / 0.5, 0.0, 1.0);
    return mix(vec3(0.28, 0.20, 0.12), vec3(0.58, 0.47, 0.30), t);
  }
  if (v < 0.08) {
    float t = (v + 0.10) / 0.18;
    return mix(vec3(0.58, 0.47, 0.30), vec3(0.20, 0.65, 0.68), t);
  }
  float t = clamp((v - 0.08) / 0.52, 0.0, 1.0);
  return mix(vec3(0.20, 0.65, 0.68), vec3(0.04, 0.24, 0.66), t);
}

vec3 viridisLike(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c0 = vec3(0.14, 0.05, 0.25);
  vec3 c1 = vec3(0.16, 0.37, 0.54);
  vec3 c2 = vec3(0.12, 0.66, 0.53);
  vec3 c3 = vec3(0.96, 0.90, 0.18);
  if (t < 0.33) return mix(c0, c1, t / 0.33);
  if (t < 0.66) return mix(c1, c2, (t - 0.33) / 0.33);
  return mix(c2, c3, (t - 0.66) / 0.34);
}

void main() {
  vec3 rgb = texture(u_rgb, v_uv).rgb;
  float nir = texture(u_nir, v_uv).r;

  if (u_mode == 0) {
    // NDVI = (NIR - Red) / (NIR + Red)
    float ndvi = (nir - rgb.r) / (nir + rgb.r + 0.001);
    fragColor = vec4(ndviColormap(ndvi), 1.0);
  } else if (u_mode == 1) {
    // NDWI = (Green - NIR) / (Green + NIR)
    float ndwi = (rgb.g - nir) / (rgb.g + nir + 0.001);
    fragColor = vec4(ndwiColormap(ndwi), 1.0);
  } else if (u_mode == 2) {
    // Simple Ratio NIR / Red
    float ratio = nir / (rgb.r + 0.04);
    float norm = clamp((ratio - 0.3) / 2.2, 0.0, 1.0);
    fragColor = vec4(viridisLike(norm), 1.0);
  } else if (u_mode == 3) {
    // Real-time local contrast adaptive unsharp / CLAHE approximation
    vec3 blur = vec3(0.0);
    float r = 4.0;
    blur += texture(u_rgb, v_uv + vec2(-r, -r) * u_texel).rgb;
    blur += texture(u_rgb, v_uv + vec2(0.0, -r) * u_texel).rgb;
    blur += texture(u_rgb, v_uv + vec2(r, -r) * u_texel).rgb;
    blur += texture(u_rgb, v_uv + vec2(-r, 0.0) * u_texel).rgb;
    blur += texture(u_rgb, v_uv + vec2(r, 0.0) * u_texel).rgb;
    blur += texture(u_rgb, v_uv + vec2(-r, r) * u_texel).rgb;
    blur += texture(u_rgb, v_uv + vec2(0.0, r) * u_texel).rgb;
    blur += texture(u_rgb, v_uv + vec2(r, r) * u_texel).rgb;
    blur /= 8.0;

    float gain = clamp(u_clipLimit * 0.42, 0.0, 2.2);
    vec3 detail = (rgb - blur) * (1.0 + gain);
    vec3 stretched = clamp((rgb - 0.06) * (1.0 + gain * 0.14) + 0.04 + detail * 0.55, 0.0, 1.0);
    // Subtle luminance-preserving saturation boost
    float lum = dot(stretched, vec3(0.299, 0.587, 0.114));
    vec3 outCol = mix(vec3(lum), stretched, 1.0 + gain * 0.18);
    fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
  } else if (u_mode == 4) {
    fragColor = vec4(vec3(rgb.r, rgb.r * 0.25, rgb.r * 0.22), 1.0);
  } else if (u_mode == 5) {
    fragColor = vec4(vec3(rgb.g * 0.22, rgb.g, rgb.g * 0.28), 1.0);
  } else if (u_mode == 6) {
    fragColor = vec4(vec3(rgb.b * 0.22, rgb.b * 0.45, rgb.b), 1.0);
  } else {
    // False-color NIR composite (CIR: NIR -> R, Red -> G, Green -> B)
    fragColor = vec4(nir, rgb.r, rgb.g, 1.0);
  }
}
`;

const MODE_INT: Record<SpectralMode, number> = {
  ndvi: 0,
  ndwi: 1,
  ratio: 2,
  clahe: 3,
  band_r: 4,
  band_g: 5,
  band_b: 6,
  band_nir: 7,
};

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function mix3(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * c, a[1] + (b[1] - a[1]) * c, a[2] + (b[2] - a[2]) * c];
}

function cpuNdviColor(v: number): [number, number, number] {
  if (v < -0.18) return mix3([8, 23, 61], [18, 69, 122], (v + 0.65) / 0.47);
  if (v < 0.02) return mix3([115, 36, 36], [194, 74, 43], (v + 0.18) / 0.2);
  if (v < 0.2) return mix3([194, 74, 43], [235, 184, 56], (v - 0.02) / 0.18);
  if (v < 0.42) return mix3([235, 184, 56], [115, 201, 61], (v - 0.2) / 0.22);
  return mix3([115, 201, 61], [10, 122, 64], (v - 0.42) / 0.42);
}

function cpuNdwiColor(v: number): [number, number, number] {
  if (v < -0.1) return mix3([71, 51, 31], [148, 120, 77], (v + 0.6) / 0.5);
  if (v < 0.08) return mix3([148, 120, 77], [51, 166, 173], (v + 0.1) / 0.18);
  return mix3([51, 166, 173], [10, 61, 168], (v - 0.08) / 0.52);
}

function renderSpectralCPU(
  rgbCanvas: HTMLCanvasElement,
  nirCanvas: HTMLCanvasElement,
  mode: SpectralMode,
  clipLimit: number
): HTMLCanvasElement {
  const w = rgbCanvas.width;
  const h = rgbCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const octx = out.getContext('2d');
  const rctx = rgbCanvas.getContext('2d');
  const nctx = nirCanvas.getContext('2d');
  if (!octx || !rctx || !nctx) return out;

  const rgbData = rctx.getImageData(0, 0, w, h).data;
  const nirData = nctx.getImageData(0, 0, w, h).data;
  const outImg = octx.createImageData(w, h);
  const dst = outImg.data;
  const gain = Math.max(0, Math.min(2.2, clipLimit * 0.35));

  for (let i = 0; i < rgbData.length; i += 4) {
    const r = rgbData[i] / 255;
    const g = rgbData[i + 1] / 255;
    const b = rgbData[i + 2] / 255;
    const nir = nirData[i] / 255;
    let cr = 0;
    let cg = 0;
    let cb = 0;

    if (mode === 'ndvi') {
      const ndvi = (nir - r) / (nir + r + 0.001);
      [cr, cg, cb] = cpuNdviColor(ndvi);
    } else if (mode === 'ndwi') {
      const ndwi = (g - nir) / (g + nir + 0.001);
      [cr, cg, cb] = cpuNdwiColor(ndwi);
    } else if (mode === 'ratio') {
      const norm = Math.max(0, Math.min(1, (nir / (r + 0.04) - 0.3) / 2.2));
      [cr, cg, cb] = mix3([36, 18, 80], [245, 229, 46], norm);
    } else if (mode === 'clahe') {
      // Local 3x3 neighborhood adaptive unsharp/contrast stretch matching GLSL shader
      const px = (i / 4) % w;
      const py = Math.floor(i / 4 / w);
      const rad = 3;
      let br = 0;
      let bg = 0;
      let bb = 0;
      let cnt = 0;
      for (const [dx, dy] of [
        [-rad, -rad],
        [0, -rad],
        [rad, -rad],
        [-rad, 0],
        [rad, 0],
        [-rad, rad],
        [0, rad],
        [rad, rad],
      ]) {
        const sx = Math.max(0, Math.min(w - 1, px + dx));
        const sy = Math.max(0, Math.min(h - 1, py + dy));
        const si = (sy * w + sx) * 4;
        br += rgbData[si] / 255;
        bg += rgbData[si + 1] / 255;
        bb += rgbData[si + 2] / 255;
        cnt++;
      }
      br /= cnt;
      bg /= cnt;
      bb /= cnt;
      const gClahe = Math.max(0, Math.min(2.2, clipLimit * 0.42));
      const dr = (r - br) * (1 + gClahe);
      const dg = (g - bg) * (1 + gClahe);
      const db = (b - bb) * (1 + gClahe);
      cr = Math.max(0, Math.min(255, ((r - 0.06) * (1 + gClahe * 0.14) + 0.04 + dr * 0.55) * 255));
      cg = Math.max(0, Math.min(255, ((g - 0.06) * (1 + gClahe * 0.14) + 0.04 + dg * 0.55) * 255));
      cb = Math.max(0, Math.min(255, ((b - 0.06) * (1 + gClahe * 0.14) + 0.04 + db * 0.55) * 255));
    } else if (mode === 'band_r') {
      cr = r * 255; cg = r * 64; cb = r * 56;
    } else if (mode === 'band_g') {
      cr = g * 56; cg = g * 255; cb = g * 72;
    } else if (mode === 'band_b') {
      cr = b * 56; cg = b * 115; cb = b * 255;
    } else {
      cr = nir * 255; cg = r * 255; cb = g * 255;
    }

    dst[i] = cr;
    dst[i + 1] = cg;
    dst[i + 2] = cb;
    dst[i + 3] = 255;
  }
  octx.putImageData(outImg, 0, 0);
  return out;
}

let sharedGlCanvas: HTMLCanvasElement | null = null;
let sharedGl: WebGL2RenderingContext | null = null;
let sharedProgram: WebGLProgram | null = null;
let sharedVao: WebGLVertexArrayObject | null = null;
let webglUnavailable = false;

function ensureWebGL2(): boolean {
  if (webglUnavailable) return false;
  if (sharedGl && sharedProgram && sharedVao) return true;
  try {
    sharedGlCanvas = document.createElement('canvas');
    const gl = sharedGlCanvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false });
    if (!gl) {
      webglUnavailable = true;
      return false;
    }
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) {
      webglUnavailable = true;
      return false;
    }
    const prog = gl.createProgram();
    if (!prog) {
      webglUnavailable = true;
      return false;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      webglUnavailable = true;
      return false;
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    sharedGl = gl;
    sharedProgram = prog;
    sharedVao = vao;
    return true;
  } catch {
    webglUnavailable = true;
    return false;
  }
}

export function isWebGL2Active(): boolean {
  return ensureWebGL2();
}

export function renderSpectralCanvas(
  rgbCanvas: HTMLCanvasElement,
  nirCanvas: HTMLCanvasElement,
  mode: SpectralMode,
  clipLimit = 2.0
): { canvas: HTMLCanvasElement; dataUrl: string; usedWebGL2: boolean; elapsedMs: number } {
  const t0 = performance.now();
  const w = rgbCanvas.width;
  const h = rgbCanvas.height;

  if (ensureWebGL2() && sharedGl && sharedGlCanvas && sharedProgram && sharedVao) {
    try {
      const gl = sharedGl;
      if (sharedGlCanvas.width !== w || sharedGlCanvas.height !== h) {
        sharedGlCanvas.width = w;
        sharedGlCanvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      gl.useProgram(sharedProgram);
      gl.bindVertexArray(sharedVao);

      const texRgb = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texRgb);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, rgbCanvas);

      const texNir = gl.createTexture();
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, texNir);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, nirCanvas);

      gl.uniform1i(gl.getUniformLocation(sharedProgram, 'u_rgb'), 0);
      gl.uniform1i(gl.getUniformLocation(sharedProgram, 'u_nir'), 1);
      gl.uniform1i(gl.getUniformLocation(sharedProgram, 'u_mode'), MODE_INT[mode]);
      gl.uniform1f(gl.getUniformLocation(sharedProgram, 'u_clipLimit'), clipLimit);
      gl.uniform2f(gl.getUniformLocation(sharedProgram, 'u_texel'), 1 / w, 1 / h);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
      const dataUrl = sharedGlCanvas.toDataURL('image/png');

      // Copy GPU framebuffer into an isolated canvas so subsequent WebGL calls don't overwrite downstream tensors
      const outCanvas = document.createElement('canvas');
      outCanvas.width = w;
      outCanvas.height = h;
      outCanvas.getContext('2d')?.drawImage(sharedGlCanvas, 0, 0);

      gl.deleteTexture(texRgb);
      gl.deleteTexture(texNir);
      return { canvas: outCanvas, dataUrl, usedWebGL2: true, elapsedMs: +(performance.now() - t0).toFixed(1) };
    } catch {
      webglUnavailable = true;
    }
  }

  const fallback = renderSpectralCPU(rgbCanvas, nirCanvas, mode, clipLimit);
  return {
    canvas: fallback,
    dataUrl: fallback.toDataURL('image/png'),
    usedWebGL2: false,
    elapsedMs: +(performance.now() - t0).toFixed(1),
  };
}

export function renderSpectralLayer(
  rgbCanvas: HTMLCanvasElement,
  nirCanvas: HTMLCanvasElement,
  mode: SpectralMode,
  clipLimit = 2.0
): { dataUrl: string; usedWebGL2: boolean; elapsedMs: number } {
  const { dataUrl, usedWebGL2, elapsedMs } = renderSpectralCanvas(rgbCanvas, nirCanvas, mode, clipLimit);
  return { dataUrl, usedWebGL2, elapsedMs };
}
