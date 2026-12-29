const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export type SessionTokenResponse = {
  userId: string;
  apiKey: string;
  token: string;
};

/**
 * Gets a new token for the signed-in session.
 * Rejects with the server's error message when the server refuses.
 */
export const fetchSessionToken = async (request: {
  environment: string;
  userId?: string;
}): Promise<SessionTokenResponse> => {
  const params = new URLSearchParams({ environment: request.environment });
  if (request.userId) params.append('user_id', request.userId);

  const res = await fetch(`${basePath}/api/auth/session-token?${params}`);
  if (!res.ok) {
    const body = await res.json().catch(() => undefined);
    throw new Error(
      body?.error || `Failed to get a session token: ${res.status}`,
    );
  }
  return res.json();
};

/**
 * Creates a token provider that renews the token of the given user through the
 * session. Returns `undefined` when `tokenEnvironment` is missing, as a token
 * that came with the URL can't be renewed.
 */
export const createSessionTokenProvider = (
  userId: string,
  tokenEnvironment: string | null | undefined,
): (() => Promise<string>) | undefined => {
  if (!tokenEnvironment) return undefined;

  return async () => {
    const session = await fetchSessionToken({
      environment: tokenEnvironment,
      userId,
    });
    if (session.userId !== userId) {
      throw new Error('The session now belongs to another user.');
    }
    return session.token;
  };
};
