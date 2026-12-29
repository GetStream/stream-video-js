import { getServerSession } from 'next-auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createToken } from '../helpers/jwt';
import handler from '../pages/api/auth/session-token';
import { callHandler } from './callHandler';

vi.mock('next-auth', () => ({ getServerSession: vi.fn(), default: vi.fn() }));
vi.mock('../pages/api/auth/[...nextauth]', () => ({ authOptions: {} }));
vi.mock('../helpers/jwt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../helpers/jwt')>()),
  createToken: vi.fn(async () => 'new-token'),
}));
vi.hoisted(() => {
  process.env.SAMPLE_APP_CALL_CONFIG = JSON.stringify({
    pronto: { apiKey: 'pronto-key', secret: 'pronto-secret' },
    'pronto-sales': { apiKey: 'sales-key', secret: 'sales-secret' },
    demo: { apiKey: 'demo-key', secret: 'demo-secret' },
  });
});

const guest = { stream: false, streamUserId: 'guest1' };
const employee = { stream: true, streamUserId: 'jane' };

describe('session-token', () => {
  beforeEach(() => {
    vi.mocked(createToken).mockClear();
    vi.mocked(getServerSession).mockResolvedValue({ user: employee });
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto');
    vi.stubEnv('STAFF_ONLY_SIGN_IN', 'true');
  });

  it('creates a 4 hour token that is not cached', async () => {
    expect(
      await callHandler(handler, { query: { environment: 'pronto' } }),
    ).toEqual({
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
      body: { userId: 'jane', apiKey: 'pronto-key', token: 'new-token' },
    });
    expect(createToken).toHaveBeenCalledExactlyOnceWith(
      'jane',
      'pronto-key',
      'pronto-secret',
      { exp: '14400' },
    );
  });

  it.each([
    ['pronto', employee, 'x'],
    ['demo', guest, 'x'],
    ['pronto-sales', guest, 'guest1'],
    ['pronto-sales', employee, 'jane'],
  ])(
    'follows the identity rules on %s for %j',
    async (deployment, user, userId) => {
      vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
      vi.mocked(getServerSession).mockResolvedValue({ user });

      expect(
        await callHandler(handler, {
          query: { environment: 'pronto', user_id: 'x' },
        }),
      ).toMatchObject({ status: 200, body: { userId } });
    },
  );

  it.each([[null], [{}], [{ user: { stream: true } }], [{ user: guest }]])(
    'requires a signed-in user, session %j',
    async (session) => {
      vi.mocked(getServerSession).mockResolvedValue(session);

      expect(await callHandler(handler)).toMatchObject({
        status: 401,
        body: { error: 'Not signed in' },
      });
      expect(createToken).not.toHaveBeenCalled();
    },
  );

  it('refuses an environment that is not available', async () => {
    expect(
      await callHandler(handler, { query: { environment: 'pronto-sales' } }),
    ).toMatchObject({ status: 403, body: { error: expect.any(String) } });
    expect(createToken).not.toHaveBeenCalled();
  });

  it('rejects an unknown environment', async () => {
    expect(
      await callHandler(handler, { query: { environment: 'Pronto' } }),
    ).toMatchObject({ status: 400, body: { error: expect.any(String) } });
  });

  it('only accepts GET', async () => {
    expect(await callHandler(handler, { method: 'POST' })).toMatchObject({
      status: 405,
      headers: { Allow: 'GET' },
    });
    expect(createToken).not.toHaveBeenCalled();
  });
});
