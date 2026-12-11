import { BackgroundSource } from './types';

type ImageInfo = {
  type: 'image';
  texture: WebGLTexture;
  width: number;
  height: number;
  url: string;
};

type ColorInfo = {
  type: 'color';
  texture: WebGLTexture;
  color: readonly [number, number, number, number];
};

type BackgroundRenderInfo = ImageInfo | ColorInfo;

/**
 * One side of a symmetric, separable Gaussian. Each tap reads two texels with
 * one bilinear fetch, placed between them in proportion to their weights.
 */
type BlurKernel = {
  offsets: Float32Array;
  weights: Float32Array;
  centerWeight: number;
  tapCount: number;
};

/**
 * Taps per side of the blur kernel, so a pass reads 2 * 8 + 1 texels at most.
 */
const BLUR_MAX_TAPS = 8;

/**
 * The long edge of the segmentation models' masks, in texels. MediaPipe scales
 * the mask up to the frame, so one model texel covers several frame pixels.
 */
const MODEL_MASK_EDGE = 256;

/**
 * Taps per axis of the mask refine kernel, at most. Enough for an 8K frame.
 */
const REFINE_MAX_TAPS = 20;

/**
 * Widens the Gaussian so that the background looks as blurred as it did with
 * the previous four-pass blur. Measured by comparing both on the same frames.
 */
const BLUR_SPREAD = 1.2;

export class WebGLRenderer {
  readonly canvas: OffscreenCanvas;
  readonly gl: WebGL2RenderingContext;

  readonly stateUpdateProgram: WebGLProgram;
  readonly maskRefineProgram: WebGLProgram;
  readonly downsampleProgram: WebGLProgram;
  readonly blurProgram: WebGLProgram;
  readonly blendProgram: WebGLProgram;

  readonly stateUpdateLocations: {
    position: number;
    texCoord: number;
    categoryTexture: WebGLUniformLocation | null;
    confidenceTexture: WebGLUniformLocation | null;
    prevStateTexture: WebGLUniformLocation | null;
    smoothingFactor: WebGLUniformLocation | null;
    smoothstepMin: WebGLUniformLocation | null;
    smoothstepMax: WebGLUniformLocation | null;
    selfieModel: WebGLUniformLocation | null;
  };
  readonly maskRefineLocations: {
    position: number;
    texCoord: number;
    maskTexture: WebGLUniformLocation | null;
    frameTexture: WebGLUniformLocation | null;
    texelSize: WebGLUniformLocation | null;
    step: WebGLUniformLocation | null;
    radius: WebGLUniformLocation | null;
    offset: WebGLUniformLocation | null;
    sigmaTexel: WebGLUniformLocation | null;
    sigmaColor: WebGLUniformLocation | null;
  };
  readonly downsampleLocations: {
    position: number;
    texCoord: number;
    frameTexture: WebGLUniformLocation | null;
    personMask: WebGLUniformLocation | null;
  };
  readonly blurLocations: {
    position: number;
    texCoord: number;
    image: WebGLUniformLocation | null;
    step: WebGLUniformLocation | null;
    offsets: WebGLUniformLocation | null;
    weights: WebGLUniformLocation | null;
    centerWeight: WebGLUniformLocation | null;
    tapCount: WebGLUniformLocation | null;
  };
  readonly blendLocations: {
    position: number;
    texCoord: number;
    frameTexture: WebGLUniformLocation | null;
    currentStateTexture: WebGLUniformLocation | null;
    backgroundTexture: WebGLUniformLocation | null;
    bgImageDimensions: WebGLUniformLocation | null;
    canvasDimensions: WebGLUniformLocation | null;
    premultipliedBackground: WebGLUniformLocation | null;
    enabled: WebGLUniformLocation | null;
  };
  readonly positionBuffer: WebGLBuffer | null;
  readonly texCoordBuffer: WebGLBuffer | null;
  readonly storedStateTextures: (WebGLTexture | null)[];
  readonly fbo: WebGLFramebuffer | null;
  readonly refineFbo: WebGLFramebuffer | null;
  readonly refinedMaskTexture: WebGLTexture | null;
  readonly frameTexture: WebGLTexture | null;
  readonly blurTexture1: WebGLTexture | null;
  readonly blurTexture2: WebGLTexture | null;
  readonly blurFbo1: WebGLFramebuffer | null;
  readonly blurFbo2: WebGLFramebuffer | null;

  private running = false;
  private static readonly DEFAULT_BG_COLOR: readonly [
    number,
    number,
    number,
    number,
  ] = [33, 150, 243, 255];
  private currentStateIndex = 0;
  /**
   * Frame size the render targets are allocated for. Re-specifying them on
   * every frame (texImage2D with null) measured ~1.5 ms/frame slower at 30 fps.
   */
  private targetWidth = 0;
  private targetHeight = 0;
  /**
   * The blur taps for the current blur settings, recomputed when they change.
   */
  private blurKernelKey = '';
  private blurKernel: BlurKernel = {
    offsets: new Float32Array(BLUR_MAX_TAPS),
    weights: new Float32Array(BLUR_MAX_TAPS),
    centerWeight: 1,
    tapCount: 0,
  };
  private backgroundRenderInfo: BackgroundRenderInfo | null = null;
  private activeBackgroundSourceIdentifier: string | null = null;

  constructor(canvas: OffscreenCanvas) {
    this.canvas = canvas;
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      desynchronized: true,
    });
    if (!gl) throw new Error('WebGL2 not supported');
    this.gl = gl;

    const stateUpdateVertexShaderSource = `attribute vec2 a_position; attribute vec2 a_texCoord; varying vec2 v_texCoord; void main() { gl_Position = vec4(a_position, 0.0, 1.0); v_texCoord = a_texCoord; }`;
    const stateUpdateFragmentShaderSource = `
      precision mediump float;
      varying vec2 v_texCoord;
      uniform sampler2D u_categoryTexture;
      uniform sampler2D u_confidenceTexture;
      uniform sampler2D u_prevStateTexture;
      uniform float u_smoothingFactor;
      uniform float u_smoothstepMin;
      uniform float u_smoothstepMax;
      uniform int u_selfieModel;

      void main() {
        vec2 prevCoord = vec2(v_texCoord.x, 1.0 - v_texCoord.y);
        float categoryValue = texture2D(u_categoryTexture, v_texCoord).r;
        float confidenceValue = texture2D(u_confidenceTexture, v_texCoord).r;

        if (u_selfieModel == 1) {
            categoryValue = 1.0 - categoryValue;
            confidenceValue = 1.0 - confidenceValue;
        }

        if (categoryValue > 0.0) {
            categoryValue = 1.0;
            confidenceValue = 1.0 - confidenceValue;
        }

        float nonLinearConfidence = smoothstep(u_smoothstepMin, u_smoothstepMax, confidenceValue);
        float prevCategoryValue = texture2D(u_prevStateTexture, prevCoord).r;
        float alpha = u_smoothingFactor * nonLinearConfidence;
        float newCategoryValue = alpha * categoryValue + (1.0 - alpha) * prevCategoryValue;

        gl_FragColor = vec4(newCategoryValue, 0.0, 0.0, 0.0);
      }
    `;
    this.stateUpdateProgram = this.createAndLinkProgram(
      stateUpdateVertexShaderSource,
      stateUpdateFragmentShaderSource,
    );
    this.stateUpdateLocations = {
      position: gl.getAttribLocation(this.stateUpdateProgram, 'a_position'),
      texCoord: gl.getAttribLocation(this.stateUpdateProgram, 'a_texCoord'),
      categoryTexture: gl.getUniformLocation(
        this.stateUpdateProgram,
        'u_categoryTexture',
      ),
      confidenceTexture: gl.getUniformLocation(
        this.stateUpdateProgram,
        'u_confidenceTexture',
      ),
      prevStateTexture: gl.getUniformLocation(
        this.stateUpdateProgram,
        'u_prevStateTexture',
      ),
      smoothingFactor: gl.getUniformLocation(
        this.stateUpdateProgram,
        'u_smoothingFactor',
      ),
      smoothstepMin: gl.getUniformLocation(
        this.stateUpdateProgram,
        'u_smoothstepMin',
      ),
      smoothstepMax: gl.getUniformLocation(
        this.stateUpdateProgram,
        'u_smoothstepMax',
      ),
      selfieModel: gl.getUniformLocation(
        this.stateUpdateProgram,
        'u_selfieModel',
      ),
    };

    const maskRefineVertexShaderSource = stateUpdateVertexShaderSource;
    // Joint bilateral filter, as in MediaPipe's own mask smoothing: the
    // kernel reaches about one model texel in each direction and is sampled
    // sparsely, so its cost doesn't grow with the frame size.
    const maskRefineFragmentShaderSource = `
      precision highp float;
      varying vec2 v_texCoord;

      uniform sampler2D u_maskTexture;
      uniform sampler2D u_frameTexture;
      uniform vec2 u_texelSize;
      uniform float u_step;
      uniform float u_radius;
      uniform float u_offset;
      uniform float u_sigmaTexel;
      uniform float u_sigmaColor;

      const int MAX_TAPS = ${REFINE_MAX_TAPS};

      float gaussian(float x, float sigma) {
        float coeff = -0.5 / (sigma * sigma * 4.0 + 1.0e-6);
        return exp((x * x) * coeff);
      }

      void main() {
        // Away from the person's outline the mask is flat, and refining it
        // changes nothing: probe around the kernel's edge and skip.
        float centerMask = texture2D(u_maskTexture, v_texCoord).r;
        vec2 reach = u_radius * u_texelSize;
        float lowest = centerMask;
        float highest = centerMask;
        for (int k = 0; k < 8; k++) {
          float angle = float(k) * 0.7853982;
          float probe = texture2D(u_maskTexture, v_texCoord + vec2(cos(angle), sin(angle)) * reach).r;
          lowest = min(lowest, probe);
          highest = max(highest, probe);
        }
        if (highest - lowest < 0.004) {
          gl_FragColor = vec4(centerMask, centerMask, centerMask, 1.0);
          return;
        }

        // The mask state was rendered into a framebuffer, so it is stored
        // vertically flipped relative to the frame. The frame is read
        // mirrored, to compare each mask texel with the image at its place.
        vec2 frameCenter = vec2(v_texCoord.x, 1.0 - v_texCoord.y);
        vec3 centerPixelColor = texture2D(u_frameTexture, frameCenter).rgb;
        float totalWeight = 0.0;
        float weightedMaskSum = 0.0;

        for (int i = 0; i < MAX_TAPS; i++) {
          float offsetY = -u_radius + u_offset + float(i) * u_step;
          if (offsetY > u_radius) break;
          for (int j = 0; j < MAX_TAPS; j++) {
            float offsetX = -u_radius + u_offset + float(j) * u_step;
            if (offsetX > u_radius) break;
            vec2 shift = vec2(offsetX, offsetY) * u_texelSize;

            vec3 neighborPixelColor = texture2D(u_frameTexture, frameCenter + vec2(shift.x, -shift.y)).rgb;
            float neighborMaskValue = texture2D(u_maskTexture, v_texCoord + shift).r;

            float spatialWeight = gaussian(length(shift), u_sigmaTexel);
            float rangeWeight = gaussian(distance(centerPixelColor, neighborPixelColor), u_sigmaColor);

            float combinedWeight = spatialWeight * rangeWeight;
            weightedMaskSum += neighborMaskValue * combinedWeight;
            totalWeight += combinedWeight;
          }
        }

        float refinedMaskValue = weightedMaskSum / max(totalWeight, 1e-6);
        gl_FragColor = vec4(refinedMaskValue, refinedMaskValue, refinedMaskValue, 1.0);
      }
    `;

    this.maskRefineProgram = this.createAndLinkProgram(
      maskRefineVertexShaderSource,
      maskRefineFragmentShaderSource,
    );
    this.maskRefineLocations = {
      position: gl.getAttribLocation(this.maskRefineProgram, 'a_position'),
      texCoord: gl.getAttribLocation(this.maskRefineProgram, 'a_texCoord'),
      maskTexture: gl.getUniformLocation(
        this.maskRefineProgram,
        'u_maskTexture',
      ),
      frameTexture: gl.getUniformLocation(
        this.maskRefineProgram,
        'u_frameTexture',
      ),
      texelSize: gl.getUniformLocation(this.maskRefineProgram, 'u_texelSize'),
      step: gl.getUniformLocation(this.maskRefineProgram, 'u_step'),
      radius: gl.getUniformLocation(this.maskRefineProgram, 'u_radius'),
      offset: gl.getUniformLocation(this.maskRefineProgram, 'u_offset'),
      sigmaTexel: gl.getUniformLocation(this.maskRefineProgram, 'u_sigmaTexel'),
      sigmaColor: gl.getUniformLocation(this.maskRefineProgram, 'u_sigmaColor'),
    };

    // Halves the frame and multiplies it by its background weight, which is
    // kept in alpha. The blur passes then read one texture per tap, and
    // dividing by the blurred weight (in the blend) leaves the person out of
    // the blurred background.
    const downsampleFragmentShaderSource = `
      precision mediump float;
      varying vec2 v_texCoord;

      uniform sampler2D u_frameTexture;
      uniform sampler2D u_personMask;

      void main() {
        // Read mirrored: each of the three framebuffer passes flips the image
        // vertically, and the blend expects the last one upright.
        vec2 coord = vec2(v_texCoord.x, 1.0 - v_texCoord.y);
        vec3 color = texture2D(u_frameTexture, coord).rgb;
        float background = 1.0 - texture2D(u_personMask, coord).r;
        gl_FragColor = vec4(color * background, background);
      }
    `;

    this.downsampleProgram = this.createAndLinkProgram(
      stateUpdateVertexShaderSource,
      downsampleFragmentShaderSource,
    );
    this.downsampleLocations = {
      position: gl.getAttribLocation(this.downsampleProgram, 'a_position'),
      texCoord: gl.getAttribLocation(this.downsampleProgram, 'a_texCoord'),
      frameTexture: gl.getUniformLocation(
        this.downsampleProgram,
        'u_frameTexture',
      ),
      personMask: gl.getUniformLocation(this.downsampleProgram, 'u_personMask'),
    };

    const blurVertexShaderSource = stateUpdateVertexShaderSource;
    const blurFragmentShaderSource = `
      precision mediump float;
      varying vec2 v_texCoord;

      uniform sampler2D u_image;
      uniform vec2 u_step;
      uniform float u_offsets[${BLUR_MAX_TAPS}];
      uniform float u_weights[${BLUR_MAX_TAPS}];
      uniform float u_centerWeight;
      uniform int u_tapCount;

      void main() {
        vec4 sum = texture2D(u_image, v_texCoord) * u_centerWeight;
        for (int i = 0; i < ${BLUR_MAX_TAPS}; i++) {
          if (i >= u_tapCount) break;
          vec2 offset = u_step * u_offsets[i];
          sum += (texture2D(u_image, v_texCoord + offset) + texture2D(u_image, v_texCoord - offset)) * u_weights[i];
        }
        gl_FragColor = sum;
      }
    `;

    this.blurProgram = this.createAndLinkProgram(
      blurVertexShaderSource,
      blurFragmentShaderSource,
    );
    this.blurLocations = {
      position: gl.getAttribLocation(this.blurProgram, 'a_position'),
      texCoord: gl.getAttribLocation(this.blurProgram, 'a_texCoord'),
      image: gl.getUniformLocation(this.blurProgram, 'u_image'),
      step: gl.getUniformLocation(this.blurProgram, 'u_step'),
      offsets: gl.getUniformLocation(this.blurProgram, 'u_offsets'),
      weights: gl.getUniformLocation(this.blurProgram, 'u_weights'),
      centerWeight: gl.getUniformLocation(this.blurProgram, 'u_centerWeight'),
      tapCount: gl.getUniformLocation(this.blurProgram, 'u_tapCount'),
    };

    const blendVertexShaderSource = stateUpdateVertexShaderSource;
    const blendFragmentShaderSource = `
      precision mediump float;
      varying vec2 v_texCoord;

      uniform sampler2D u_frameTexture;
      uniform sampler2D u_currentStateTexture;
      uniform sampler2D u_backgroundTexture;
      uniform vec2 u_bgImageDimensions;
      uniform vec2 u_canvasDimensions;
      uniform int u_premultipliedBackground;
      uniform int u_enabled;

      vec4 getMixedFragColor(vec2 bgTexCoord, vec2 categoryCoord, vec2 offset) {
          vec4 backgroundColor = texture2D(u_backgroundTexture, bgTexCoord + offset);
          if (u_premultipliedBackground == 1) {
            // the blurred background holds color times its background weight
            backgroundColor = vec4(backgroundColor.rgb / max(backgroundColor.a, 0.004), 1.0);
          }
          vec4 frameColor = texture2D(u_frameTexture, v_texCoord + offset);
          float categoryValue = texture2D(u_currentStateTexture, categoryCoord + offset).r;
          // narrows the band where the background shows through the person's edge
          categoryValue = smoothstep(0.35, 0.85, categoryValue);
          return mix(backgroundColor, frameColor, categoryValue);
      }

      void main() {
        if (u_enabled == 0) {
          gl_FragColor = texture2D(u_frameTexture, v_texCoord);
          return;
        }

        vec2 categoryCoord = v_texCoord;
        float categoryValue = texture2D(u_currentStateTexture, categoryCoord).r;

        float canvasAspect = u_canvasDimensions.x / u_canvasDimensions.y;
          float bgAspect = u_bgImageDimensions.x / u_bgImageDimensions.y;

          vec2 bgTexCoord = v_texCoord;
          float scaleX = 1.0;
          float scaleY = 1.0;
          float offsetX = 0.0;
          float offsetY = 0.0;

          if (canvasAspect < bgAspect) {
              scaleY = 1.0;
              scaleX = bgAspect / canvasAspect;
              offsetX = (1.0 - scaleX) / 2.0;
          } else {
              scaleX = 1.0;
              scaleY = canvasAspect / bgAspect;
              offsetY = (1.0 - scaleY) / 2.0;
          }

          bgTexCoord = vec2((v_texCoord.x - offsetX) / scaleX, (v_texCoord.y - offsetY) / scaleY);
          gl_FragColor = getMixedFragColor(bgTexCoord, categoryCoord, vec2(0.0, 0.0));
    }`;

    this.blendProgram = this.createAndLinkProgram(
      blendVertexShaderSource,
      blendFragmentShaderSource,
    );
    this.blendLocations = {
      position: gl.getAttribLocation(this.blendProgram, 'a_position'),
      texCoord: gl.getAttribLocation(this.blendProgram, 'a_texCoord'),
      frameTexture: gl.getUniformLocation(this.blendProgram, 'u_frameTexture'),
      currentStateTexture: gl.getUniformLocation(
        this.blendProgram,
        'u_currentStateTexture',
      ),
      backgroundTexture: gl.getUniformLocation(
        this.blendProgram,
        'u_backgroundTexture',
      ),
      bgImageDimensions: gl.getUniformLocation(
        this.blendProgram,
        'u_bgImageDimensions',
      ),
      canvasDimensions: gl.getUniformLocation(
        this.blendProgram,
        'u_canvasDimensions',
      ),
      premultipliedBackground: gl.getUniformLocation(
        this.blendProgram,
        'u_premultipliedBackground',
      ),
      enabled: gl.getUniformLocation(this.blendProgram, 'u_enabled'),
    };

    this.positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    this.texCoordBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.texCoordBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]),
      gl.STATIC_DRAW,
    );

    this.storedStateTextures = Array.from({ length: 2 }, () => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array([0, 0, 0, 255]),
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return tex;
    });
    gl.bindTexture(gl.TEXTURE_2D, null);

    this.fbo = gl.createFramebuffer();
    this.refineFbo = gl.createFramebuffer();

    const refinedTex = gl.createTexture();
    this.frameTexture = gl.createTexture();
    if (!refinedTex) throw new Error('Failed to create refined mask texture');
    gl.bindTexture(gl.TEXTURE_2D, this.frameTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // linear: the blur's downsample averages 2x2 texels with one fetch
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, refinedTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.refinedMaskTexture = refinedTex;

    const mkColorTex = () => {
      const t = gl.createTexture();
      if (!t) throw new Error('Failed to create blur texture');
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return t;
    };
    this.blurTexture1 = mkColorTex();
    this.blurTexture2 = mkColorTex();

    const mkFbo = (tex: WebGLTexture | null) => {
      const fb = gl.createFramebuffer();
      if (!fb || !tex) throw new Error('Failed to create blur FBO');
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        tex,
        0,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return fb;
    };
    this.blurFbo1 = mkFbo(this.blurTexture1);
    this.blurFbo2 = mkFbo(this.blurTexture2);

    this.running = true;
  }

  private createAndLinkProgram(
    vsSource: string,
    fsSource: string,
  ): WebGLProgram {
    const vs = this.createShader(this.gl.VERTEX_SHADER, vsSource);
    const fs = this.createShader(this.gl.FRAGMENT_SHADER, fsSource);
    const prog = this.gl.createProgram();
    if (!prog) throw new Error('Failed to create program');
    this.gl.attachShader(prog, vs);
    this.gl.attachShader(prog, fs);
    this.gl.linkProgram(prog);
    if (!this.gl.getProgramParameter(prog, this.gl.LINK_STATUS)) {
      console.error('Program link error:', this.gl.getProgramInfoLog(prog));
      this.gl.deleteProgram(prog);
      throw new Error('Link fail');
    }
    this.gl.detachShader(prog, vs);
    this.gl.detachShader(prog, fs);
    this.gl.deleteShader(vs);
    this.gl.deleteShader(fs);
    return prog;
  }

  private createShader(type: number, source: string): WebGLShader {
    const shader = this.gl.createShader(type);
    if (!shader) throw new Error(`Failed to create shader type: ${type}`);
    this.gl.shaderSource(shader, source);
    this.gl.compileShader(shader);
    if (!this.gl.getShaderParameter(shader, this.gl.COMPILE_STATUS)) {
      console.error('Shader compile error:', this.gl.getShaderInfoLog(shader));
      this.gl.deleteShader(shader);
      throw new Error('Failed to compile shader');
    }
    return shader;
  }

  private createColorTexture(
    r: number,
    g: number,
    b: number,
    a: number,
  ): {
    texture: WebGLTexture;
    color: readonly [number, number, number, number];
  } {
    const texture = this.gl.createTexture();
    if (!texture) throw new Error('Failed to create texture for color');
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    const pixel = new Uint8Array([r, g, b, a]);
    this.gl.texImage2D(
      this.gl.TEXTURE_2D,
      0,
      this.gl.RGBA,
      1,
      1,
      0,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      pixel,
    );
    this.gl.texParameteri(
      this.gl.TEXTURE_2D,
      this.gl.TEXTURE_WRAP_S,
      this.gl.CLAMP_TO_EDGE,
    );
    this.gl.texParameteri(
      this.gl.TEXTURE_2D,
      this.gl.TEXTURE_WRAP_T,
      this.gl.CLAMP_TO_EDGE,
    );
    this.gl.texParameteri(
      this.gl.TEXTURE_2D,
      this.gl.TEXTURE_MIN_FILTER,
      this.gl.NEAREST,
    );
    this.gl.texParameteri(
      this.gl.TEXTURE_2D,
      this.gl.TEXTURE_MAG_FILTER,
      this.gl.NEAREST,
    );
    this.gl.bindTexture(this.gl.TEXTURE_2D, null);
    return { texture, color: [r, g, b, a] as const };
  }

  private updateBackgroundIfNeeded(newSource?: BackgroundSource | null) {
    const gl = this.gl;
    let newIdentifier: string;

    if (!newSource) {
      const [r, g, b, a] = WebGLRenderer.DEFAULT_BG_COLOR;
      newIdentifier = `color(${r},${g},${b},${a})`;
    } else {
      newIdentifier = newSource.url;
    }

    if (
      newIdentifier === this.activeBackgroundSourceIdentifier &&
      this.backgroundRenderInfo
    ) {
      return;
    }

    if (this.backgroundRenderInfo) {
      gl.deleteTexture(this.backgroundRenderInfo.texture);
      this.backgroundRenderInfo = null;
    }
    this.activeBackgroundSourceIdentifier = newIdentifier;

    if (!newSource) {
      const [r, g, b, a] = WebGLRenderer.DEFAULT_BG_COLOR;
      const colorTexData = this.createColorTexture(r, g, b, a);
      this.backgroundRenderInfo = {
        type: 'color',
        texture: colorTexData.texture,
        color: colorTexData.color,
      };
      this.activeBackgroundSourceIdentifier = `color(${r},${g},${b},${a})`;
    } else {
      {
        const { media, url } = newSource as { media: ImageBitmap; url: string };
        const texture = this.gl.createTexture();
        if (!texture) {
          throw new Error('Failed to create texture object for image.');
        }
        this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
        this.gl.texImage2D(
          this.gl.TEXTURE_2D,
          0,
          this.gl.RGBA,
          this.gl.RGBA,
          this.gl.UNSIGNED_BYTE,
          media,
        );
        this.gl.texParameteri(
          this.gl.TEXTURE_2D,
          this.gl.TEXTURE_WRAP_S,
          this.gl.CLAMP_TO_EDGE,
        );
        this.gl.texParameteri(
          this.gl.TEXTURE_2D,
          this.gl.TEXTURE_WRAP_T,
          this.gl.CLAMP_TO_EDGE,
        );
        this.gl.texParameteri(
          this.gl.TEXTURE_2D,
          this.gl.TEXTURE_MIN_FILTER,
          this.gl.LINEAR,
        );
        this.gl.texParameteri(
          this.gl.TEXTURE_2D,
          this.gl.TEXTURE_MAG_FILTER,
          this.gl.LINEAR,
        );
        this.gl.bindTexture(this.gl.TEXTURE_2D, null);

        this.backgroundRenderInfo = {
          type: 'image',
          texture,
          width: media.width,
          height: media.height,
          url,
        };
      }
    }
  }

  public render(
    videoFrame: VideoFrame,
    options: {
      backgroundSource?: BackgroundSource | null;
      bgBlur: number;
      bgBlurRadius: number;
      isSelfieMode: boolean;
      segmentationOptions?: {
        smoothingFactor?: number;
        smoothstepMin?: number;
        smoothstepMax?: number;
      };
    },
    categoryTexture?: WebGLTexture,
    confidenceTexture?: WebGLTexture,
  ) {
    if (!this.running) return;
    const {
      gl,
      fbo,
      frameTexture,
      storedStateTextures,
      stateUpdateProgram,
      stateUpdateLocations,
      refineFbo,
      refinedMaskTexture,
      maskRefineProgram,
      maskRefineLocations,
      blendProgram,
      blendLocations,
      downsampleProgram,
      downsampleLocations,
      blurProgram,
      blurLocations,
      blurFbo1,
      blurFbo2,
      blurTexture1,
      blurTexture2,
    } = this;

    const { displayWidth: width, displayHeight: height } = videoFrame;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    if (!categoryTexture || !confidenceTexture) {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.useProgram(blendProgram);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, frameTexture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        videoFrame,
      );
      gl.uniform1i(blendLocations.frameTexture, 0);
      gl.uniform1i(blendLocations.enabled, 0);

      gl.enableVertexAttribArray(blendLocations.position);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
      gl.vertexAttribPointer(blendLocations.position, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(blendLocations.texCoord);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.texCoordBuffer);
      gl.vertexAttribPointer(blendLocations.texCoord, 2, gl.FLOAT, false, 0, 0);

      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, null);

      return;
    }

    this.ensureRenderTargets(width, height);
    const halfWidth = Math.max(1, Math.round(width / 2));
    const halfHeight = Math.max(1, Math.round(height / 2));

    const readStateIndex = this.currentStateIndex;
    const writeStateIndex = (this.currentStateIndex + 1) % 2;
    const prevStateTexture = storedStateTextures[readStateIndex];
    const newStateTexture = storedStateTextures[writeStateIndex];

    this.updateBackgroundIfNeeded(options.backgroundSource);

    // Uploaded before any draw of this renderer: in WebKit the upload is a
    // synchronous call that waits for every command queued ahead of it.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, frameTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      videoFrame,
    );

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      newStateTexture,
      0,
    );

    gl.viewport(0, 0, width, height);
    gl.useProgram(stateUpdateProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, categoryTexture);
    gl.uniform1i(stateUpdateLocations.categoryTexture, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, confidenceTexture);
    gl.uniform1i(stateUpdateLocations.confidenceTexture, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, prevStateTexture);
    gl.uniform1i(stateUpdateLocations.prevStateTexture, 2);

    gl.uniform1f(
      stateUpdateLocations.smoothingFactor,
      options.segmentationOptions?.smoothingFactor ?? 0.8,
    );
    gl.uniform1f(
      stateUpdateLocations.smoothstepMin,
      options.segmentationOptions?.smoothstepMin ?? 0.6,
    );
    gl.uniform1f(
      stateUpdateLocations.smoothstepMax,
      options.segmentationOptions?.smoothstepMax ?? 0.9,
    );

    gl.uniform1i(
      stateUpdateLocations.selfieModel,
      options.isSelfieMode ? 1 : 0,
    );

    gl.enableVertexAttribArray(stateUpdateLocations.position);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.vertexAttribPointer(
      stateUpdateLocations.position,
      2,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.enableVertexAttribArray(stateUpdateLocations.texCoord);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.texCoordBuffer);
    gl.vertexAttribPointer(
      stateUpdateLocations.texCoord,
      2,
      gl.FLOAT,
      false,
      0,
      0,
    );

    gl.drawArrays(gl.TRIANGLES, 0, 6);

    gl.bindFramebuffer(gl.FRAMEBUFFER, refineFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      refinedMaskTexture,
      0,
    );

    gl.viewport(0, 0, width, height);
    gl.useProgram(maskRefineProgram);

    gl.enableVertexAttribArray(maskRefineLocations.position);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.vertexAttribPointer(
      maskRefineLocations.position,
      2,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.enableVertexAttribArray(maskRefineLocations.texCoord);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.texCoordBuffer);
    gl.vertexAttribPointer(
      maskRefineLocations.texCoord,
      2,
      gl.FLOAT,
      false,
      0,
      0,
    );

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, newStateTexture);
    gl.uniform1i(maskRefineLocations.maskTexture, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, frameTexture);
    gl.uniform1i(maskRefineLocations.frameTexture, 1);

    gl.uniform2f(maskRefineLocations.texelSize, 1.0 / width, 1.0 / height);
    // The model's mask is about MODEL_MASK_EDGE texels on its long edge, however
    // large the frame is: the kernel spans one of those texels each way.
    const sigmaSpace = Math.max(1, Math.max(width, height) / MODEL_MASK_EDGE);
    const refineStep = Math.max(1, Math.sqrt(sigmaSpace) * 0.66);
    gl.uniform1f(maskRefineLocations.step, refineStep);
    gl.uniform1f(maskRefineLocations.radius, sigmaSpace);
    gl.uniform1f(
      maskRefineLocations.offset,
      refineStep > 1 ? refineStep * 0.5 : 0,
    );
    gl.uniform1f(
      maskRefineLocations.sigmaTexel,
      Math.max(1.0 / width, 1.0 / height) * sigmaSpace,
    );
    gl.uniform1f(maskRefineLocations.sigmaColor, 0.1);

    gl.drawArrays(gl.TRIANGLES, 0, 6);

    gl.disableVertexAttribArray(maskRefineLocations.position);
    gl.disableVertexAttribArray(maskRefineLocations.texCoord);

    let backgroundTexToUse: WebGLTexture | null;
    let bgWToSend = width;
    let bgHToSend = height;

    const blurBackground = options.bgBlur > 0 && options.bgBlurRadius > 0;
    if (blurBackground) {
      const blurW = halfWidth;
      const blurH = halfHeight;
      const bindQuad = (locations: { position: number; texCoord: number }) => {
        gl.enableVertexAttribArray(locations.position);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
        gl.vertexAttribPointer(locations.position, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(locations.texCoord);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.texCoordBuffer);
        gl.vertexAttribPointer(locations.texCoord, 2, gl.FLOAT, false, 0, 0);
      };
      gl.viewport(0, 0, blurW, blurH);

      // 1. frame -> blurTexture1: half size, weighted by the background mask
      gl.useProgram(downsampleProgram);
      bindQuad(downsampleLocations);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, frameTexture);
      gl.uniform1i(downsampleLocations.frameTexture, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, refinedMaskTexture);
      gl.uniform1i(downsampleLocations.personMask, 1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, blurFbo1);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // 2. horizontal into blurTexture2, 3. vertical back into blurTexture1
      const kernel = this.getBlurKernel(options.bgBlur, options.bgBlurRadius);
      gl.useProgram(blurProgram);
      bindQuad(blurLocations);
      gl.uniform1i(blurLocations.image, 0);
      gl.uniform1fv(blurLocations.offsets, kernel.offsets);
      gl.uniform1fv(blurLocations.weights, kernel.weights);
      gl.uniform1f(blurLocations.centerWeight, kernel.centerWeight);
      gl.uniform1i(blurLocations.tapCount, kernel.tapCount);
      gl.activeTexture(gl.TEXTURE0);

      gl.bindTexture(gl.TEXTURE_2D, blurTexture1);
      gl.uniform2f(blurLocations.step, 1.0 / blurW, 0.0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, blurFbo2);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindTexture(gl.TEXTURE_2D, blurTexture2);
      gl.uniform2f(blurLocations.step, 0.0, 1.0 / blurH);
      gl.bindFramebuffer(gl.FRAMEBUFFER, blurFbo1);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      backgroundTexToUse = blurTexture1!;
      bgWToSend = blurW;
      bgHToSend = blurH;
    } else if (options.backgroundSource && this.backgroundRenderInfo) {
      backgroundTexToUse = this.backgroundRenderInfo.texture;
      if (this.backgroundRenderInfo.type === 'image') {
        bgWToSend = this.backgroundRenderInfo.width;
        bgHToSend = this.backgroundRenderInfo.height;
      } else {
        bgWToSend = width;
        bgHToSend = height;
      }
    } else {
      backgroundTexToUse = this.backgroundRenderInfo?.texture ?? null;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.useProgram(blendProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, frameTexture);
    gl.uniform1i(blendLocations.frameTexture, 0);
    gl.uniform1i(
      blendLocations.premultipliedBackground,
      blurBackground ? 1 : 0,
    );
    gl.uniform1i(blendLocations.enabled, 1);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, refinedMaskTexture);
    gl.uniform1i(blendLocations.currentStateTexture, 1);

    if (backgroundTexToUse) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, backgroundTexToUse);

      gl.uniform1i(blendLocations.backgroundTexture, 2);
      gl.uniform2f(blendLocations.bgImageDimensions, bgWToSend, bgHToSend);
      gl.uniform2f(blendLocations.canvasDimensions, width, height);
    } else {
      gl.uniform2f(blendLocations.bgImageDimensions, width, height);
      gl.uniform2f(blendLocations.canvasDimensions, width, height);
    }

    gl.enableVertexAttribArray(blendLocations.position);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.vertexAttribPointer(blendLocations.position, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(blendLocations.texCoord);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.texCoordBuffer);
    gl.vertexAttribPointer(blendLocations.texCoord, 2, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.TRIANGLES, 0, 6);

    for (let i = 0; i < 3; ++i) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    this.currentStateIndex = writeStateIndex;
  }

  public close() {
    if (!this.running) return;
    this.running = false;

    const { gl, fbo, refineFbo, refinedMaskTexture, blurFbo1, blurFbo2 } = this;

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    if (fbo) gl.deleteFramebuffer(fbo);
    if (refineFbo) gl.deleteFramebuffer(refineFbo);
    if (blurFbo1) gl.deleteFramebuffer(blurFbo1);
    if (blurFbo2) gl.deleteFramebuffer(blurFbo2);

    gl.deleteProgram(this.stateUpdateProgram);
    gl.deleteProgram(this.maskRefineProgram);
    gl.deleteProgram(this.downsampleProgram);
    gl.deleteProgram(this.blurProgram);
    gl.deleteProgram(this.blendProgram);

    if (this.positionBuffer) gl.deleteBuffer(this.positionBuffer);
    if (this.texCoordBuffer) gl.deleteBuffer(this.texCoordBuffer);

    if (refinedMaskTexture) gl.deleteTexture(refinedMaskTexture);
    if (this.frameTexture) gl.deleteTexture(this.frameTexture);
    if (this.blurTexture1) gl.deleteTexture(this.blurTexture1);
    if (this.blurTexture2) gl.deleteTexture(this.blurTexture2);
    this.storedStateTextures.forEach((t) => t && gl.deleteTexture(t));
    this.storedStateTextures.splice(0, this.storedStateTextures.length);
    if (this.backgroundRenderInfo?.texture) {
      gl.deleteTexture(this.backgroundRenderInfo.texture);
      this.backgroundRenderInfo = null;
    }
    this.activeBackgroundSourceIdentifier = null;
  }

  /**
   * Returns the blur taps for the given blur settings.
   *
   * The spread matches what the previous blur gave for the same settings: it
   * ran its 21-tap kernel twice per axis, once in frame pixels and once in
   * half-size texels, so the variances add up to five times one pass.
   */
  private getBlurKernel = (
    bgBlur: number,
    bgBlurRadius: number,
  ): BlurKernel => {
    const key = `${bgBlur}/${bgBlurRadius}`;
    if (key === this.blurKernelKey) return this.blurKernel;

    const legacySigma = bgBlur * 0.7;
    const legacyStep = bgBlurRadius / 10;
    let weightSum = 0;
    let variance = 0;
    for (let i = -10; i <= 10; i++) {
      const offset = i * legacyStep;
      const weight = Math.exp(-(offset * offset) / (2 * legacySigma ** 2));
      weightSum += weight;
      variance += weight * offset * offset;
    }
    const sigmaPx = Math.sqrt((5 * variance) / weightSum) * BLUR_SPREAD;
    // in half-size texels, less the 2x2 average of the downsample
    const sigma = Math.sqrt(Math.max(sigmaPx * sigmaPx - 0.25, 0.01)) / 2;

    const radius = Math.min(
      2 * BLUR_MAX_TAPS,
      Math.max(1, Math.ceil(2.5 * sigma)),
    );
    const gauss = (x: number) =>
      x > radius ? 0 : Math.exp(-(x * x) / (2 * sigma * sigma));
    let total = gauss(0);
    for (let i = 1; i <= radius; i++) total += 2 * gauss(i);

    const offsets = new Float32Array(BLUR_MAX_TAPS);
    const weights = new Float32Array(BLUR_MAX_TAPS);
    let tapCount = 0;
    for (let i = 1; i <= radius; i += 2) {
      const near = gauss(i);
      const far = gauss(i + 1);
      weights[tapCount] = (near + far) / total;
      offsets[tapCount] = (i * near + (i + 1) * far) / (near + far);
      tapCount++;
    }

    this.blurKernelKey = key;
    this.blurKernel = {
      offsets,
      weights,
      centerWeight: gauss(0) / total,
      tapCount,
    };
    return this.blurKernel;
  };

  /**
   * (Re)allocates the render targets for a frame size: the two mask state
   * textures and the refined mask at full resolution, the two blur buffers
   * at half resolution.
   */
  private ensureRenderTargets(width: number, height: number) {
    if (width === this.targetWidth && height === this.targetHeight) return;
    this.targetWidth = width;
    this.targetHeight = height;
    const { gl } = this;
    const halfWidth = Math.max(1, Math.round(width / 2));
    const halfHeight = Math.max(1, Math.round(height / 2));
    const allocate = (texture: WebGLTexture | null, w: number, h: number) => {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        w,
        h,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
    };
    for (const texture of this.storedStateTextures) {
      allocate(texture, width, height);
    }
    allocate(this.refinedMaskTexture, width, height);
    allocate(this.blurTexture1, halfWidth, halfHeight);
    allocate(this.blurTexture2, halfWidth, halfHeight);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
}
