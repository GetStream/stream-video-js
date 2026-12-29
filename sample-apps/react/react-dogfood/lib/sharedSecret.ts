import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Checks an `Authorization: Bearer <secret>` header against a shared secret.
 * Never valid when either side is missing.
 */
export const hasValidBearer = (
  authorization: string | undefined,
  secret: string | undefined,
): boolean => {
  const scheme = 'Bearer ';
  if (!secret || !authorization?.startsWith(scheme)) return false;
  return timingSafeEqual(
    digest(authorization.slice(scheme.length)),
    digest(secret),
  );
};
