/**
 * Bundle-time QA switches. Committed defaults are off; `scripts/ios-spm-build.sh` rewrites this file
 * in its throwaway copy only (`QA_AUTOJOIN=1`), never here.
 */
// Join the default call on launch (simulator check for `STREAM_QA join ok`, no taps needed).
export const QA_AUTOJOIN = false;
