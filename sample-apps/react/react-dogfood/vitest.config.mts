import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const sdkStub = fileURLToPath(
  new URL('./__tests__/sdkStub.ts', import.meta.url),
);

export default defineConfig({
  resolve: {
    alias: {
      // the pages import these packages, which aren't built when CI runs the tests
      '@stream-io/video-react-sdk': sdkStub,
      '@stream-io/audio-filters-web': sdkStub,
    },
  },
  test: {
    environment: 'node',
    include: ['__tests__/**/*.test.ts'],
    unstubEnvs: true,
  },
});
