/**
 * How long a model file request may wait for the server's response.
 * Only the response has to arrive in time: a slow download that is making
 * progress is bounded by the caller's overall deadline instead.
 */
const RESPONSE_TIMEOUT_MS = 10000;

const ABORTED_MESSAGE = 'Noise cancellation initialization was aborted';

/**
 * Fetches the given URL as an `ArrayBuffer`.
 * Fails when the server doesn't respond within `RESPONSE_TIMEOUT_MS`,
 * and when the caller's `signal` aborts.
 */
const fetchAsset = async (
  url: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> => {
  // A local controller, so that the response timeout can abort this request
  // alone (without the newer `AbortSignal.any`).
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal.addEventListener('abort', onAbort);
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, RESPONSE_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timeoutId);
    }
    if (!response.ok) {
      throw new Error(
        `Failed to fetch ${url}: ${response.status} ${response.statusText}`.trim(),
      );
    }
    return await response.arrayBuffer();
  } catch (err) {
    if (timedOut) {
      throw new Error(
        `No response from ${url} within ${RESPONSE_TIMEOUT_MS} ms`,
      );
    }
    throw err;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
};

/**
 * The weights file version the engine reads.
 */
const WEIGHTS_VERSION = 1;

/**
 * Checks the header of a Sotto weights file: the magic `SOTT` and the
 * version, each 4 bytes. The engine checks the rest.
 */
const checkWeights = (weights: ArrayBuffer, url: string) => {
  const header = new Uint8Array(weights, 0, Math.min(8, weights.byteLength));
  if (
    header.length < 8 ||
    String.fromCharCode(...header.subarray(0, 4)) !== 'SOTT'
  ) {
    throw new Error(`${url} is not a Sotto weights file`);
  }
  const version = new DataView(weights).getUint32(4, true);
  if (version !== WEIGHTS_VERSION) {
    throw new Error(
      `${url} is version ${version}, the engine reads version ${WEIGHTS_VERSION}`,
    );
  }
};

/**
 * A minimal module that uses `f32x4.relaxed_madd`: it validates only where
 * WebAssembly relaxed SIMD is supported (Chromium browsers at the time of
 * writing).
 */
const RELAXED_SIMD_TEST_MODULE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 19, 1,
  17, 0, 65, 0, 253, 15, 65, 0, 253, 15, 65, 0, 253, 15, 253, 133, 2, 11,
]);

/**
 * Whether the faster engine build, which needs relaxed SIMD, can run here.
 */
export const supportsRelaxedSimd = () => {
  try {
    return WebAssembly.validate(RELAXED_SIMD_TEST_MODULE);
  } catch {
    return false;
  }
};

const addProcessorModule = (ctx: AudioContext, url: string) =>
  ctx.audioWorklet.addModule(url);

/**
 * Loads the worklet and the model into the given audio context,
 * creates the worklet node and posts the model to it.
 *
 * It doesn't wait for the worklet's `ready` reply: the worklet may only run
 * once the audio context does (e.g., after a user gesture), so the caller
 * listens for `ready` and `error` on the node's port. The port isn't started
 * here, so those messages queue until the caller starts it.
 * The node starts with its bypass on, so it processes nothing until
 * `set_bypass { enabled: false }` is posted.
 *
 * Loads `engine-relaxed.wasm` where relaxed SIMD is supported, and
 * `engine.wasm` elsewhere. Both compute the same output; the relaxed build
 * uses a fused multiply-add and takes about a third less CPU.
 *
 * The caller bounds the load with `signal`: aborting it cancels the fetches
 * and rejects with a generic error (the caller knows the cause).
 * No node is returned once the signal has aborted.
 * Only `signal.aborted` and the `abort` event are used, which older Safari
 * versions support too.
 */
export const createProcessorNode = async (
  ctx: AudioContext,
  opts: { basePath: string; model: string; signal: AbortSignal },
): Promise<AudioWorkletNode> => {
  const { signal } = opts;
  const base = opts.basePath.replace(/\/+$/, '');
  const prefix = `${base}/models/${opts.model}`;
  const weightsUrl = `${prefix}/weights.bin`;
  const engine = supportsRelaxedSimd() ? 'engine-relaxed' : 'engine';

  const [wasmBytes, weightBytes] = await Promise.all([
    fetchAsset(`${prefix}/${engine}.wasm`, signal),
    fetchAsset(weightsUrl, signal),
    addProcessorModule(ctx, `${base}/processor.js`),
  ]);
  // `addModule` can't be aborted, so check before creating the node
  if (signal.aborted) throw new Error(ABORTED_MESSAGE);
  checkWeights(weightBytes, weightsUrl);

  const node = new AudioWorkletNode(ctx, 'stream-noise-cancellation', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    // the processor reads the first channel only: downmix stereo input
    channelCount: 1,
    channelCountMode: 'explicit',
  });
  node.port.postMessage({ type: 'init', wasmBytes, weightBytes }, [
    wasmBytes,
    weightBytes,
  ]);
  node.port.postMessage({ type: 'set_bypass', enabled: true });
  return node;
};
