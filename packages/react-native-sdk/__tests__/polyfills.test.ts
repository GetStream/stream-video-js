const textEncodingPolyfillLoaded = jest.fn();
const setupURLPolyfill = jest.fn();

const globals = globalThis as Record<string, unknown>;
const originalURLSearchParams = URLSearchParams;
const originalTextEncoder = globals.TextEncoder;
const originalTextDecoder = globals.TextDecoder;

/** Mimics React Native 0.79: `set` is not implemented. */
class WithoutSetURLSearchParams extends originalURLSearchParams {
  override set(): void {
    throw new Error('URLSearchParams.set is not implemented');
  }
}

const loadPolyfills = () => {
  jest.isolateModules(() => {
    jest.doMock('text-encoding-polyfill', () => {
      textEncodingPolyfillLoaded();
      return {};
    });
    jest.doMock('react-native-url-polyfill', () => ({ setupURLPolyfill }));
    require('../src/utils/internal/polyfills');
  });
};

describe('polyfills', () => {
  afterEach(() => {
    globals.URLSearchParams = originalURLSearchParams;
    globals.TextEncoder = originalTextEncoder;
    globals.TextDecoder = originalTextDecoder;
    jest.clearAllMocks();
  });

  it('loads no polyfill when the runtime has what the SDK needs', () => {
    loadPolyfills();

    expect(textEncodingPolyfillLoaded).not.toHaveBeenCalled();
    expect(setupURLPolyfill).not.toHaveBeenCalled();
  });

  it('loads the text encoding polyfill when TextDecoder is missing', () => {
    delete globals.TextDecoder;

    loadPolyfills();

    expect(textEncodingPolyfillLoaded).toHaveBeenCalledTimes(1);
    expect(setupURLPolyfill).not.toHaveBeenCalled();
  });

  it('loads the text encoding polyfill when TextEncoder is missing', () => {
    delete globals.TextEncoder;

    loadPolyfills();

    expect(textEncodingPolyfillLoaded).toHaveBeenCalledTimes(1);
  });

  it('sets up the URL polyfill when URLSearchParams.set is not implemented', () => {
    globals.URLSearchParams = WithoutSetURLSearchParams;

    loadPolyfills();

    expect(setupURLPolyfill).toHaveBeenCalledTimes(1);
    expect(textEncodingPolyfillLoaded).not.toHaveBeenCalled();
  });

  it('sets up the URL polyfill when URLSearchParams is missing', () => {
    delete globals.URLSearchParams;

    loadPolyfills();

    expect(setupURLPolyfill).toHaveBeenCalledTimes(1);
  });
});
