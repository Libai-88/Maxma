/**
 * liquid-waves.ts — WebGL1 全屏液态波浪扭曲层。
 *
 * 纹理来源：主进程 capturePage 抓拍的当前窗口快照 PNG。拍 3 双抖时把快照贴到顶层做两个
 * 径向冲击波折射扭曲，末段 850–960ms 淡出露出底层真实 DOM。任何环节失败或 context lost
 * 都静默降级（supported=false），由调用方只保留 DOM 双抖动位移，绝不阻塞主时间轴。
 */

const VERTEX_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

const FRAGMENT_SRC = `
precision mediump float;
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform vec2 u_p1;
uniform vec2 u_p2;
uniform float u_age1;
uniform float u_age2;
uniform float u_amp;
varying vec2 v_uv;

vec2 ripple(vec2 uv, vec2 center, float age, float aspect) {
  if (age < 0.0 || age > 0.65) return vec2(0.0);
  vec2 d = (uv - center) * vec2(aspect, 1.0);
  float r = length(d);
  float front = age * 1.65;
  float band = exp(-pow((r - front) / 0.13, 2.0));
  float decay = exp(-age * 4.2);
  float phase = (r - front) * 52.0;
  return (d / max(r, 0.0001)) * sin(phase) * band * decay * u_amp * 0.028;
}

void main() {
  float aspect = u_res.x / max(u_res.y, 1.0);
  // canvas CSS 为 104%（left/top -2%），内收 UV 使快照与底层真实 DOM 像素对齐
  vec2 baseUv = (v_uv - 0.5) * 0.961538 + 0.5;
  vec2 offset = ripple(v_uv, u_p1, u_age1, aspect) + ripple(v_uv, u_p2, u_age2, aspect);
  vec2 uv = clamp(baseUv - offset, 0.002, 0.998);
  float r = texture2D(u_tex, clamp(uv + offset * 0.08, 0.002, 0.998)).r;
  float g = texture2D(u_tex, uv).g;
  float b = texture2D(u_tex, clamp(uv - offset * 0.08, 0.002, 0.998)).b;
  gl_FragColor = vec4(r, g, b, 1.0);
}
`

export interface WaveFrameParams {
  opacity: number
  amp: number
  age1: number
  age2: number
  p1?: [number, number]
  p2?: [number, number]
}

export class LiquidWaveLayer {
  readonly canvas: HTMLCanvasElement
  private gl: WebGLRenderingContext | null
  private program: WebGLProgram | null = null
  private tex: WebGLTexture | null = null
  private buf: WebGLBuffer | null = null
  private locs: Record<string, WebGLUniformLocation | null> = {}
  private aPos: number = -1
  supported = false
  lost = false
  textureUploaded = false
  drawnFrames = 0
  fallbackReason = ''
  private onFallback?: (reason: string) => void

  constructor(doc: Document, onFallback?: (reason: string) => void) {
    this.onFallback = onFallback
    this.canvas = doc.createElement('canvas')
    this.canvas.className = 'companion-wave-canvas'
    this.canvas.dataset.waveActive = '0'
    Object.assign(this.canvas.style, {
      position: 'absolute', left: '-2%', top: '-2%', width: '104%', height: '104%',
      pointerEvents: 'none', zIndex: '60', opacity: '0',
    })
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      this.lost = true
      this.supported = false
      this.canvas.dataset.waveActive = 'lost'
      this.onFallback?.('webglcontextlost')
    })
    const gl = this.canvas.getContext('webgl', { alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false }) as WebGLRenderingContext | null
    this.gl = gl
    if (!gl) {
      this.fallbackReason = 'webgl-unavailable'
      return
    }
    try {
      this.setupGl(gl)
      // 预热编译 shader 与管线（用 1×1 空像素做一次静默绘制，避免拍 3 首次 drawArrays 触发驱动懒编译卡顿）
      this.canvas.width = 2
      this.canvas.height = 2
      const one = new Uint8Array(4)
      gl.bindTexture(gl.TEXTURE_2D, this.tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, one)
      this.textureUploaded = true
      this.render({ opacity: 1, amp: 0, age1: -1, age2: -1 })
      this.textureUploaded = false
      this.hide()
      this.supported = true
    } catch (err) {
      this.fallbackReason = err instanceof Error ? err.message : 'shader-compile-failed'
      this.supported = false
    }
  }

  private setupGl(gl: WebGLRenderingContext) {
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)
      if (!s) throw new Error('createShader failed')
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const info = gl.getShaderInfoLog(s) || 'compile failed'
        gl.deleteShader(s)
        throw new Error(info)
      }
      return s
    }
    const vs = compile(gl.VERTEX_SHADER, VERTEX_SRC)
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SRC)
    const prog = gl.createProgram()
    if (!prog) throw new Error('createProgram failed')
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link failed')
    this.program = prog
    this.aPos = gl.getAttribLocation(prog, 'a_pos')
    for (const name of ['u_tex', 'u_res', 'u_p1', 'u_p2', 'u_age1', 'u_age2', 'u_amp']) {
      this.locs[name] = gl.getUniformLocation(prog, name)
    }
    this.buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    this.tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  }

  attach(parent: HTMLElement) {
    if (!this.supported) return false
    parent.appendChild(this.canvas)
    return true
  }

  /** 原始 BGRA 位图直接上传（2×2 步长降采样 + 通道/行翻转一次整数循环完成，几毫秒就绪，无 PNG 编解码卡顿）。 */
  uploadRawFrame(raw: { bgra: Uint8Array; width: number; height: number } | null | undefined): boolean {
    if (!this.supported || !this.gl || !this.tex || !raw || !raw.width || !raw.height) return false
    try {
      const { bgra, width, height } = raw
      const view = bgra instanceof Uint8Array ? bgra : new Uint8Array((bgra as unknown as ArrayBuffer) || 0)
      const step = Math.max(1, Math.round(Math.max(width, height) / 960))
      const outW = Math.max(2, Math.floor(width / step))
      const outH = Math.max(2, Math.floor(height / step))
      const rgba = new Uint8Array(outW * outH * 4)
      let dst = 0
      for (let dr = 0; dr < outH; dr++) {
        let sr = height - 1 - dr * step
        if (sr < 0) sr = 0
        for (let dx = 0; dx < outW; dx++) {
          const si = (sr * width + dx * step) * 4
          rgba[dst] = view[si + 2] ?? 0
          rgba[dst + 1] = view[si + 1] ?? 0
          rgba[dst + 2] = view[si] ?? 0
          rgba[dst + 3] = 255
          dst += 4
        }
      }
      const gl = this.gl
      gl.bindTexture(gl.TEXTURE_2D, this.tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, outW, outH, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
      this.canvas.width = outW
      this.canvas.height = outH
      this.textureUploaded = true
      return true
    } catch (err) {
      this.fallbackReason = err instanceof Error ? err.message : 'raw-upload-failed'
      return false
    }
  }

  async uploadSnapshot(png: ArrayBuffer | Uint8Array, timeoutMs = 80): Promise<boolean> {
    if (!this.supported || !this.gl || !this.tex) return false
    try {
      const bytes = new Uint8Array(png.byteLength)
      bytes.set(png instanceof Uint8Array ? png : new Uint8Array(png))
      const blob = new Blob([bytes], { type: 'image/png' })
      const bitmapPromise = createImageBitmap(blob, { resizeWidth: 1536, resizeQuality: 'low' }).catch(() => createImageBitmap(blob))
      const timer = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('decode-timeout')), timeoutMs))
      const bitmap = await Promise.race([bitmapPromise, timer])
      if (!this.supported || this.lost) { bitmap.close?.(); return false }
      const gl = this.gl
      gl.bindTexture(gl.TEXTURE_2D, this.tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
      this.canvas.width = bitmap.width
      this.canvas.height = bitmap.height
      bitmap.close?.()
      this.textureUploaded = true
      return true
    } catch (err) {
      this.fallbackReason = err instanceof Error ? err.message : 'snapshot-upload-failed'
      return false
    }
  }

  render(frame: WaveFrameParams) {
    if (!this.supported || this.lost || !this.gl || !this.textureUploaded || frame.opacity <= 0.001) {
      this.canvas.style.opacity = '0'
      this.canvas.dataset.waveActive = '0'
      return
    }
    const gl = this.gl
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.useProgram(this.program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    if (this.locs.u_tex) gl.uniform1i(this.locs.u_tex, 0)
    if (this.locs.u_res) gl.uniform2f(this.locs.u_res, this.canvas.width, this.canvas.height)
    const p1 = frame.p1 ?? [0.42, 0.5]
    const p2 = frame.p2 ?? [0.58, 0.5]
    if (this.locs.u_p1) gl.uniform2f(this.locs.u_p1, p1[0], p1[1])
    if (this.locs.u_p2) gl.uniform2f(this.locs.u_p2, p2[0], p2[1])
    if (this.locs.u_age1) gl.uniform1f(this.locs.u_age1, frame.age1)
    if (this.locs.u_age2) gl.uniform1f(this.locs.u_age2, frame.age2)
    if (this.locs.u_amp) gl.uniform1f(this.locs.u_amp, frame.amp)
    if (this.aPos >= 0 && this.buf) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf)
      gl.enableVertexAttribArray(this.aPos)
      gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0)
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    this.drawnFrames++
    this.canvas.style.opacity = String(Math.min(1, frame.opacity))
    this.canvas.dataset.waveActive = '1'
  }

  hide() {
    this.canvas.style.opacity = '0'
    this.canvas.dataset.waveActive = '0'
  }

  dispose() {
    const gl = this.gl
    if (gl) {
      try {
        if (this.tex) gl.deleteTexture(this.tex)
        if (this.buf) gl.deleteBuffer(this.buf)
        if (this.program) gl.deleteProgram(this.program)
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      } catch { /* ignore */ }
    }
    this.gl = null
    this.supported = false
    this.canvas.remove()
  }
}
