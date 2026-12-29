import type { GetServerSidePropsContext } from 'next';
import { getServerSession } from 'next-auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callHandler } from './callHandler';

vi.mock('next-auth', () => ({ getServerSession: vi.fn(), default: vi.fn() }));

const createToken = vi.hoisted(() => vi.fn(async () => 'new-token'));
vi.mock('../helpers/jwt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../helpers/jwt')>()),
  createToken,
}));

const guest = { stream: false, streamUserId: 'guest1' };
const employee = { stream: true, streamUserId: 'jane' };

const load = async (user: object, query: Record<string, string>) => {
  vi.mocked(getServerSession).mockResolvedValue({ user });
  const { getServerSideCredentialsProps } =
    await import('../lib/getServerSideCredentialsProps');
  return getServerSideCredentialsProps({
    req: { url: '/join/123' },
    resolvedUrl: '/join/123',
    res: {},
    query,
  } as unknown as GetServerSidePropsContext);
};

const requestTokens = async (environment: string) => {
  const { default: tokenHandler } =
    await import('../pages/api/auth/create-token');
  const { default: sampleHandler } = await import('../pages/api/call/sample');
  return [
    await callHandler(tokenHandler, { query: { environment } }),
    await callHandler(sampleHandler, { query: { app_type: environment } }),
  ];
};

const canSignIn = async (profile: object) => {
  const { authOptions } = await import('../pages/api/auth/[...nextauth]');
  return authOptions.callbacks!.signIn!({
    account: { provider: 'google' },
    profile: {
      email: 'jane@getstream.io',
      email_verified: true,
      hd: 'getstream.io',
      ...profile,
    },
  } as never);
};

beforeEach(() => {
  vi.resetModules();
  createToken.mockClear();
  vi.stubEnv('STREAM_API_KEY', 'own-key');
  vi.stubEnv('STREAM_SECRET_KEY', 'own-secret');
  vi.stubEnv(
    'SAMPLE_APP_CALL_CONFIG',
    JSON.stringify({
      demo: { apiKey: 'demo-key', secret: 'demo-secret' },
      'pronto-sales': { apiKey: 'sales-key', secret: 'sales-secret' },
    }),
  );
});

describe('on pronto-sales', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto-sales');
  });

  it.each([
    ['a guest', guest, { exp: '14400' }],
    ['an employee', employee, expect.objectContaining({ role: 'stream' })],
  ])('keeps %s signed in as themselves', async (_, user, params) => {
    const result = await load(user, { user_id: 'x', environment: 'demo' });

    expect(createToken).toHaveBeenCalledExactlyOnceWith(
      user.streamUserId,
      'own-key',
      'own-secret',
      params,
    );
    expect(result).toMatchObject({
      props: { apiKey: 'own-key', user: { id: user.streamUserId } },
    });
  });

  it.each(['pronto', 'demo'])(
    'does not create tokens or sample calls for %s',
    async (environment) => {
      const responses = await requestTokens(environment);

      expect(responses.map(({ status }) => status)).toEqual([404, 404]);
      expect(createToken).not.toHaveBeenCalled();
    },
  );

  it('accepts Google accounts of the Stream Workspace', async () => {
    expect(await canSignIn({})).toBe(true);
  });

  it.each([
    ['a personal account', { hd: undefined }],
    ['another Workspace', { hd: 'example.com' }],
    ['an unverified email', { email_verified: false }],
    ['another email domain', { email: 'jane@example.com' }],
  ])('refuses %s', async (_, profile) => {
    expect(await canSignIn(profile)).toBe(false);
  });
});

describe.each(['pronto', 'demo'])('on %s', (deployment) => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
  });

  it('does not create pronto-sales tokens', async () => {
    const responses = await requestTokens('pronto-sales');

    expect(responses.map(({ status }) => status)).toEqual([403, 403]);
    expect(await load(employee, { environment: 'pronto-sales' })).toEqual({
      notFound: true,
    });
    expect(createToken).not.toHaveBeenCalled();
  });

  it('still accepts a user and environment from the link', async () => {
    const result = await load(employee, { user_id: 'x', environment: 'demo' });

    expect(result).toMatchObject({
      props: { apiKey: 'demo-key', user: { id: 'x' } },
    });
  });

  it('still creates demo tokens and sample calls', async () => {
    const responses = await requestTokens('demo');

    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
  });
});
