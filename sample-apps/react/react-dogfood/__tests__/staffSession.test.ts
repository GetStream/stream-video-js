import type { GetServerSidePropsContext } from 'next';
import type { Session } from 'next-auth';
import { getServerSession } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAppSession } from '../lib/session';
import { authOptions } from '../pages/api/auth/[...nextauth]';
import { getServerSideProps } from '../pages/auth/signin';

vi.mock('next-auth', () => ({ getServerSession: vi.fn(), default: vi.fn() }));

const day = 24 * 60 * 60 * 1000;
const callbacks = authOptions.callbacks!;

const signInWithGoogle = async () =>
  callbacks.jwt!({
    token: { email: 'jane@getstream.io', sub: '1' },
    account: { provider: 'google' },
    profile: {
      email: 'jane@getstream.io',
      email_verified: true,
      hd: 'getstream.io',
    },
  } as never);

const useSessionOf = async (token: Partial<JWT>) => {
  const session = await callbacks.session!({
    token,
    session: { user: { name: 'Jane', email: 'jane@getstream.io' } },
  } as never);
  vi.mocked(getServerSession).mockResolvedValue(session as Session);
};

const context = {
  req: {},
  res: {},
  query: {},
} as unknown as GetServerSidePropsContext;

describe('a staff session', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto-sales');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is accepted for 7 days after signing in, also when renewed', async () => {
    const token = await signInWithGoogle();
    vi.advanceTimersByTime(6 * day);
    const renewed = await callbacks.jwt!({ token } as never);
    await useSessionOf(renewed);

    expect(await getAppSession(context)).toMatchObject({
      user: { stream: true, streamUserId: 'jane' },
    });
  });

  it('counts as signed out after 7 days, also when renewed', async () => {
    const token = await signInWithGoogle();
    vi.advanceTimersByTime(6 * day);
    const renewed = await callbacks.jwt!({ token } as never);
    vi.advanceTimersByTime(1 * day + 1000);
    await useSessionOf(renewed);

    expect(await getAppSession(context)).toBeNull();
  });

  it('counts as signed out when its sign-in time is unknown', async () => {
    await useSessionOf({ stream: true, email: 'jane@getstream.io' });

    expect(await getAppSession(context)).toBeNull();
  });

  it('is not replaced by a guest session without asking', async () => {
    await useSessionOf({ stream: true, email: 'jane@getstream.io' });
    expect(await getServerSideProps(context)).toMatchObject({
      props: { autoSignInAllowed: false },
    });

    vi.mocked(getServerSession).mockResolvedValue(null);
    expect(await getServerSideProps(context)).toMatchObject({
      props: { autoSignInAllowed: true },
    });
  });
});

it('keeps guest sessions without a sign-in time', async () => {
  await useSessionOf({ sub: 'guest1' });

  expect(await getAppSession(context)).toMatchObject({
    user: { streamUserId: 'guest1' },
  });
});
