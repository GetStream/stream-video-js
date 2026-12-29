import type { GetServerSidePropsContext } from 'next';
import { getServerSession } from 'next-auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createToken } from '../helpers/jwt';
import { getServerSideCredentialsProps } from '../lib/getServerSideCredentialsProps';
import { getServerSideProps as getGuestServerSideProps } from '../pages/guest/join/[guestCallId]';

vi.mock('next-auth', () => ({ getServerSession: vi.fn(), default: vi.fn() }));
vi.mock('../pages/api/auth/[...nextauth]', () => ({ authOptions: {} }));
vi.mock('../helpers/jwt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../helpers/jwt')>()),
  createToken: vi.fn(async () => 'new-token'),
}));
vi.mock('../lib/environmentConfig', () => ({
  getEnvironmentConfig: (environment: string) => ({
    apiKey: `${environment}-key`,
    secret: `${environment}-secret`,
  }),
}));

const signIn = (user: { stream: boolean; streamUserId?: string }) => {
  vi.mocked(getServerSession).mockResolvedValue({ user });
};

const load = (query: Record<string, string | string[]> = {}) =>
  getServerSideCredentialsProps({
    req: { url: '/_next/data/build/join/123.json' },
    resolvedUrl: '/join/123',
    res: {},
    query,
  } as unknown as GetServerSidePropsContext);

const tokenFor = (userId: string) =>
  `header.${Buffer.from(JSON.stringify({ user_id: userId })).toString('base64')}.signature`;

describe('getServerSideCredentialsProps', () => {
  beforeEach(() => {
    vi.mocked(createToken).mockClear();
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto');
    vi.stubEnv('STAFF_ONLY_SIGN_IN', 'true');
  });

  it.each([
    ['demo', { stream: false, streamUserId: 'guest1' }],
    ['pronto', { stream: true, streamUserId: 'jane' }],
  ])('creates a 4 hour token on %s for %j', async (deployment, user) => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
    signIn(user);
    const result = await load();

    expect(createToken).toHaveBeenCalledExactlyOnceWith(
      user.streamUserId,
      'pronto-key',
      'pronto-secret',
      expect.objectContaining({ exp: '14400' }),
    );
    expect(result).toMatchObject({
      props: {
        apiKey: 'pronto-key',
        userToken: 'new-token',
        user: { id: user.streamUserId },
        tokenEnvironment: 'pronto',
      },
    });
  });

  it('accepts a guest on pronto when staff-only sign-in is off', async () => {
    vi.stubEnv('STAFF_ONLY_SIGN_IN', undefined);
    signIn({ stream: false, streamUserId: 'guest1' });

    expect(await load()).toMatchObject({
      props: { user: { id: 'guest1' }, tokenEnvironment: 'pronto' },
    });
    expect(
      await load({ user_id: 'x', environment: 'pronto-staging' }),
    ).toMatchObject({
      props: { user: { id: 'x' }, tokenEnvironment: 'pronto-staging' },
    });
  });

  it.each([[{}], [{ token: tokenFor('host') }]])(
    'asks a guest to sign in on pronto, query %j',
    async (query) => {
      signIn({ stream: false, streamUserId: 'guest1' });

      expect(await load(query)).toEqual({
        redirect: {
          destination: '/auth/signin?callbackUrl=%2Fjoin%2F123',
          permanent: false,
        },
      });
      expect(createToken).not.toHaveBeenCalled();
    },
  );

  it('uses the requested environment for the token and its renewal', async () => {
    signIn({ stream: true, streamUserId: 'jane' });
    const result = await load({ environment: 'demo', user_id: 'x' });

    expect(createToken).toHaveBeenCalledExactlyOnceWith(
      'x',
      'demo-key',
      'demo-secret',
      expect.anything(),
    );
    expect(result).toMatchObject({ props: { tokenEnvironment: 'demo' } });
  });

  it('keeps the employee identity and role on pronto-sales', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto-sales');
    signIn({ stream: true, streamUserId: 'jane' });
    await load({ user_id: 'x' });

    expect(createToken).toHaveBeenCalledExactlyOnceWith(
      'jane',
      'pronto-key',
      'pronto-secret',
      expect.objectContaining({ role: 'stream' }),
    );
  });

  it('keeps the guest identity on pronto-sales, without a role', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto-sales');
    signIn({ stream: false, streamUserId: 'guest1' });
    await load({ user_id: 'x' });

    expect(createToken).toHaveBeenCalledExactlyOnceWith(
      'guest1',
      'pronto-key',
      'pronto-secret',
      expect.not.objectContaining({ role: expect.anything() }),
    );
  });

  it('returns not found for an environment that is not available', async () => {
    signIn({ stream: true, streamUserId: 'jane' });

    expect(await load({ environment: 'pronto-sales' })).toEqual({
      notFound: true,
    });
    expect(createToken).not.toHaveBeenCalled();
  });

  it('keeps a token from the URL and does not offer to renew it', async () => {
    signIn({ stream: true, streamUserId: 'jane' });
    const token = tokenFor('host');

    expect(await load({ token, api_key: 'other-key' })).toMatchObject({
      props: {
        apiKey: 'other-key',
        userToken: token,
        user: { id: 'host' },
        tokenEnvironment: null,
      },
    });
    expect(createToken).not.toHaveBeenCalled();
  });

  it('treats repeated params as absent', async () => {
    signIn({ stream: true, streamUserId: 'jane' });

    expect(
      await load({
        token: ['a', 'b'],
        api_key: ['a', 'b'],
        user_id: ['a', 'b'],
        environment: ['a', 'b'],
      }),
    ).toMatchObject({
      props: {
        apiKey: 'pronto-key',
        userToken: 'new-token',
        user: { id: 'jane' },
      },
    });
  });

  it('signs out a session without a user id', async () => {
    signIn({ stream: true });

    expect(await load({ user_id: 'x' })).toMatchObject({
      redirect: { destination: '/auth/signout' },
    });
  });
});

describe('guest join page', () => {
  const loadGuestPage = () =>
    getGuestServerSideProps({
      req: { url: '/_next/data/build/guest/join/123.json' },
      resolvedUrl: '/guest/join/123',
      res: {},
      query: { guestCallId: '123' },
    } as unknown as GetServerSidePropsContext);

  beforeEach(() => {
    vi.mocked(createToken).mockClear();
    vi.stubEnv('STAFF_ONLY_SIGN_IN', 'true');
    vi.stubEnv('STREAM_API_KEY', 'own-key');
    vi.stubEnv('STREAM_SECRET_KEY', 'own-secret');
  });

  it.each([
    ['demo', 'true', null],
    ['pronto-sales', 'true', null],
    ['pronto', undefined, null],
    ['pronto', 'true', { user: { stream: true, streamUserId: 'jane' } }],
  ])(
    'is open without handing out a token on %s with STAFF_ONLY_SIGN_IN=%s, session %j',
    async (deployment, setting, session) => {
      vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
      vi.stubEnv('STAFF_ONLY_SIGN_IN', setting);
      vi.mocked(getServerSession).mockResolvedValue(session);
      const result = await loadGuestPage();

      expect(result).toMatchObject({ props: { apiKey: 'own-key' } });
      expect(result).not.toHaveProperty('props.token');
      expect(createToken).not.toHaveBeenCalled();
    },
  );

  it.each([[null], [{ user: { stream: false, streamUserId: 'guest1' } }]])(
    'asks to sign in on staff-only pronto, session %j',
    async (session) => {
      vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto');
      vi.mocked(getServerSession).mockResolvedValue(session);

      expect(await loadGuestPage()).toEqual({
        redirect: {
          destination: '/auth/signin?callbackUrl=%2Fguest%2Fjoin%2F123',
          permanent: false,
        },
      });
    },
  );
});
