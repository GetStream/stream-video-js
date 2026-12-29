import type { GetServerSidePropsContext } from 'next';
import { getServerSession } from 'next-auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-auth', () => ({ getServerSession: vi.fn(), default: vi.fn() }));

const google = (email: string, profile: object = {}) => ({
  account: { provider: 'google' },
  profile: { email, email_verified: true, hd: 'getstream.io', ...profile },
});
const guest = { account: { provider: 'stream-demo-login' } };

const loadAuthOptions = async (deployment: string) => {
  vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
  return (await import('../pages/api/auth/[...nextauth]')).authOptions;
};

const providerIds = async (deployment: string) =>
  (await loadAuthOptions(deployment)).providers.map(({ id }) => id);

const canSignIn = async (deployment: string, params: object) => {
  const { callbacks } = await loadAuthOptions(deployment);
  return callbacks!.signIn!(params as never);
};

describe('sign-in', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  describe.each(['pronto', 'pronto-staging'])('on %s', (deployment) => {
    beforeEach(() => {
      vi.stubEnv('STAFF_ONLY_SIGN_IN', 'true');
    });

    it.each(['production', 'preview', undefined])(
      'only offers Google, Vercel environment %s',
      async (vercelEnvironment) => {
        vi.stubEnv('VERCEL_ENV', vercelEnvironment);
        expect(await providerIds(deployment)).toEqual(['google']);
      },
    );

    it('accepts verified Stream accounts', async () => {
      expect(await canSignIn(deployment, google('jane@getstream.io'))).toBe(
        true,
      );
    });

    it.each([
      ['another domain', google('jane@example.com')],
      ['a longer domain', google('jane@getstream.io.example.com')],
      ['a similar domain', google('jane@notgetstream.io')],
      ['a subdomain', google('jane@mail.getstream.io')],
      [
        'an unverified email',
        google('jane@getstream.io', { email_verified: false }),
      ],
      ['a personal account', google('jane@getstream.io', { hd: undefined })],
      ['another Workspace', google('jane@getstream.io', { hd: 'example.com' })],
      ['a guest', guest],
    ])('refuses %s', async (_, params) => {
      expect(await canSignIn(deployment, params)).toBe(false);
    });

    it('also offers the guest account when staff-only sign-in is off', async () => {
      vi.stubEnv('STAFF_ONLY_SIGN_IN', undefined);
      expect(await providerIds(deployment)).toEqual([
        'stream-demo-login',
        'google',
      ]);
      expect(await canSignIn(deployment, guest)).toBe(true);
      expect(await canSignIn(deployment, google('jane@example.com'))).toBe(
        false,
      );
    });
  });

  it.each([
    ['demo', ['stream-demo-login']],
    ['pronto-sales', ['stream-demo-login', 'google']],
  ])('keeps the guest account on %s', async (deployment, providers) => {
    expect(await providerIds(deployment)).toEqual(providers);
    expect(await canSignIn(deployment, guest)).toBe(true);
  });

  it.each([
    ['getstream.io', true],
    [undefined, false],
  ])(
    'on pronto-sales, a Google account in Workspace %s is accepted: %s',
    async (hd, accepted) => {
      const params = google('jane@getstream.io', { hd });
      expect(await canSignIn('pronto-sales', params)).toBe(accepted);
    },
  );
});

describe('sign-in page', () => {
  const load = async (deployment: string, stream: boolean) => {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
    vi.stubEnv('STAFF_ONLY_SIGN_IN', 'true');
    vi.mocked(getServerSession).mockResolvedValue({ user: { stream } });
    const { getServerSideProps } = await import('../pages/auth/signin');
    return getServerSideProps({
      req: {},
      res: {},
      query: {},
    } as unknown as GetServerSidePropsContext);
  };

  it('is shown to a guest session on staff-only pronto', async () => {
    expect(await load('pronto', false)).toMatchObject({
      props: { autoSignInAllowed: false },
    });
  });

  it.each([
    ['pronto', true],
    ['demo', false],
  ])(
    'is skipped when signed in on %s, employee: %s',
    async (deployment, stream) => {
      expect(await load(deployment, stream)).toHaveProperty('redirect');
    },
  );
});
