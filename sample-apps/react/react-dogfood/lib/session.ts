import type { GetServerSidePropsContext } from 'next';
import { getServerSession } from 'next-auth';
import { authOptions } from '../pages/api/auth/[...nextauth]';
import { isStaffOnlyDeployment } from './tokenPolicy';

type SessionRequest = Pick<GetServerSidePropsContext, 'req' | 'res'>;

/**
 * Like `getServerSession`, but treats expired staff sessions as signed out, and
 * on staff-only deployments also guest sessions, so the ones created earlier
 * are not reused.
 */
export const getAppSession = async ({ req, res }: SessionRequest) => {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.user) return null;
  if (isStaffOnlyDeployment() && !session.user.stream) return null;
  return session;
};

/** Whether an employee was signed in, but has to sign in with Google again. */
export const hasExpiredStaffSession = async ({ req, res }: SessionRequest) => {
  const session = await getServerSession(req, res, authOptions);
  return !!session && !session.user;
};

export const redirectToSignIn = (
  url: string | undefined,
  options: { signInAutomatically?: boolean } = {},
) => {
  const params = new URLSearchParams();
  if (url) params.append('callbackUrl', url);
  if (options.signInAutomatically) params.append('signIn', '1');
  return {
    redirect: { destination: `/auth/signin?${params}`, permanent: false },
  };
};
