/** The error code of a request that the user's role does not allow. */
const NOT_ALLOWED_CODE = 17;

export const isPermissionDenied = (error: unknown): boolean =>
  (error as { code?: unknown } | undefined)?.code === NOT_ALLOWED_CODE;
