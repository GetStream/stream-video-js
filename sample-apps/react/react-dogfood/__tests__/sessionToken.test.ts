import { beforeEach, describe, expect, it, vi } from 'vitest';

const respondWith = (body: unknown, init?: ResponseInit) =>
  vi
    .mocked(fetch)
    .mockResolvedValue(
      typeof body === 'string'
        ? new Response(body, init)
        : Response.json(body, init),
    );

const requestedUrl = () => {
  const [url] = vi.mocked(fetch).mock.calls[0];
  return new URL(url as string, 'https://example.com');
};

describe('session token helpers', () => {
  let helpers: typeof import('../helpers/sessionToken');
  beforeEach(async () => {
    vi.stubGlobal('fetch', vi.fn());
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/video/demos');
    vi.resetModules();
    helpers = await import('../helpers/sessionToken');
  });

  it('renews the token for the same user and environment', async () => {
    respondWith({ userId: 'jane', apiKey: 'key', token: 'renewed' });
    const provider = helpers.createSessionTokenProvider('jane', 'demo');

    await expect(provider!()).resolves.toBe('renewed');
    const url = requestedUrl();
    expect(url.pathname).toBe('/video/demos/api/auth/session-token');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      environment: 'demo',
      user_id: 'jane',
    });
  });

  it('rejects when the session belongs to another user', async () => {
    respondWith({ userId: 'john', apiKey: 'key', token: 'renewed' });
    const provider = helpers.createSessionTokenProvider('jane', 'pronto');

    await expect(provider!()).rejects.toThrow(/another user/);
  });

  it.each([null, undefined])(
    'offers no provider when the token environment is %s',
    (environment) => {
      expect(
        helpers.createSessionTokenProvider('jane', environment),
      ).toBeUndefined();
    },
  );

  it('rejects with the error from the server', async () => {
    respondWith({ error: 'Not signed in' }, { status: 401 });

    await expect(
      helpers.fetchSessionToken({ environment: 'pronto' }),
    ).rejects.toThrow('Not signed in');
  });

  it('rejects with the status when the error is not JSON', async () => {
    respondWith('<html>', { status: 502 });

    await expect(
      helpers.fetchSessionToken({ environment: 'pronto' }),
    ).rejects.toThrow('502');
  });

  it('leaves the user id out when none is given', async () => {
    respondWith({ userId: 'jane', apiKey: 'key', token: 'renewed' });
    await helpers.fetchSessionToken({ environment: 'demo' });

    expect(requestedUrl().searchParams.has('user_id')).toBe(false);
  });
});
