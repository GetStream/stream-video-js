import type { NextApiHandler } from 'next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createToken } from '../helpers/jwt';
import createTokenHandler from '../pages/api/auth/create-token';
import createSampleCallHandler from '../pages/api/call/sample';
import { callHandler } from './callHandler';

vi.hoisted(() => {
  const app = { apiKey: 'key', secret: 'secret' };
  process.env.SAMPLE_APP_CALL_CONFIG = JSON.stringify({
    pronto: app,
    'pronto-sales': app,
    'pronto-staging': app,
    'added-later': app,
    demo: app,
  });
});
vi.mock('../helpers/jwt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../helpers/jwt')>()),
  createToken: vi.fn(async () => 'new-token'),
}));

const signInRequired = {
  status: 403,
  body: { error: 'Tokens for this environment require signing in.' },
};

describe.each([
  ['create-token', createTokenHandler as NextApiHandler, 'environment'],
  ['sample', createSampleCallHandler as NextApiHandler, 'app_type'],
])('%s', (_, handler, param) => {
  beforeEach(() => {
    vi.mocked(createToken).mockClear();
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto');
  });

  it.each(['pronto', 'pronto-staging'])('serves %s', async (environment) => {
    const response = await callHandler(handler, {
      query: { [param]: environment },
    });

    expect(response).toMatchObject({
      status: 200,
      body: { apiKey: 'key', token: 'new-token' },
    });
  });

  it.each([
    ['pronto', 'pronto', 'true'],
    ['pronto-staging', 'pronto', 'true'],
    ['pronto', 'demo', undefined],
    ['pronto-staging', 'demo', undefined],
    ['pronto-sales', 'pronto', undefined],
    ['added-later', 'pronto', undefined],
  ])(
    'refuses %s on %s with STAFF_ONLY_SIGN_IN=%s',
    async (environment, deployment, setting) => {
      vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
      vi.stubEnv('STAFF_ONLY_SIGN_IN', setting);
      const response = await callHandler(handler, {
        query: { [param]: environment },
      });

      expect(response).toMatchObject(signInRequired);
      expect(createToken).not.toHaveBeenCalled();
    },
  );

  it('rejects a public environment that is not configured', async () => {
    const response = await callHandler(handler, {
      query: { [param]: 'livestream' },
    });

    expect(response.status).toBe(400);
    expect(createToken).not.toHaveBeenCalled();
  });

  it('serves demo', async () => {
    const response = await callHandler(handler, {
      query: { [param]: 'demo' },
    });

    expect(response).toMatchObject({
      status: 200,
      body: { apiKey: 'key', token: 'new-token' },
    });
  });
});

describe('create-token', () => {
  it('serves demo when no environment is requested', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto');
    const response = await callHandler(createTokenHandler);

    expect(response.status).toBe(200);
  });

  it('ignores the removed api_key param', async () => {
    const response = await callHandler(createTokenHandler, {
      query: { api_key: 'hd8szvscpxvd' },
    });

    expect(response).toMatchObject({ status: 200, body: { apiKey: 'key' } });
  });
});
