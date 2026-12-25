import { defineConfig } from 'eslint/config';
import { base, generated, react } from '@stream-io/js-config/eslint';
import { reactNative } from '@stream-io/js-config/eslint/react-native';

const reactNativeFiles = [
  'packages/react-native-sdk/**',
  'packages/react-native-callingx/**',
  'packages/video-filters-react-native/**',
  'packages/noise-cancellation-react-native/**',
  'sample-apps/react-native/**',
];

export default defineConfig(
  base,
  react,
  reactNative.map((config) => ({ ...config, files: reactNativeFiles })),
  generated(['packages/client/src/gen/coordinator/**/*.ts']),
  {
    // Third-party FastEnhancer runtime and model files, vendored as is.
    ignores: [
      'packages/audio-filters-web/src/fastenhancer/processor.js',
      'packages/audio-filters-web/src/fastenhancer/models/**',
    ],
  },
  {
    rules: {
      // Optional peer dependencies (reanimated, callingx, filters, ...) are
      // loaded lazily and typed with `typeof import('...')`, and test mocks
      // type `importOriginal` the same way.
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { disallowTypeAnnotations: false },
      ],
      // Under `verbatimModuleSyntax`, `import { type A } from './a'` is kept
      // as a side-effect `import './a'`, which changes bundle module order.
      '@typescript-eslint/no-import-type-side-effects': 'error',
      // TODO(js-config): replacing `Function` changes public types
      // (StreamClient.resolveConnectionId, ...), 13 violations
      '@typescript-eslint/no-unsafe-function-type': 'off',
    },
  },
);
