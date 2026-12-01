/** @type {import('jest').Config} */
module.exports = {
  preset: '@react-native/jest-preset',
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/e2e/'],
  moduleNameMapper: {
    // Workspace dependencies must use the same React copy as the app and renderer.
    '^react($|/.*)': '<rootDir>/node_modules/react$1',
  },
};
