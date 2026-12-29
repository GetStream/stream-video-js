import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadConfig = async (
  config: Record<string, unknown>,
  environment = 'pronto',
) => {
  vi.stubEnv('SAMPLE_APP_CALL_CONFIG', JSON.stringify(config));
  const { getEnvironmentConfig } = await import('../lib/environmentConfig');
  return getEnvironmentConfig(environment);
};

describe('the pronto environment', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('STREAM_API_KEY', 'own-key');
    vi.stubEnv('STREAM_SECRET_KEY', 'own-secret');
  });

  it('uses the keys of the deployment', async () => {
    expect(await loadConfig({})).toMatchObject({
      apiKey: 'own-key',
      secret: 'own-secret',
    });
  });

  it('prefers the keys of the deployment over a configured entry', async () => {
    expect(
      await loadConfig({
        pronto: { apiKey: 'other', secret: 'other', deepLink: 'link' },
      }),
    ).toEqual({ apiKey: 'own-key', secret: 'own-secret', deepLink: 'link' });
  });

  it.each(['STREAM_API_KEY', 'STREAM_SECRET_KEY'])(
    'uses a configured entry when %s is missing',
    async (name) => {
      vi.stubEnv(name, undefined);
      expect(
        await loadConfig({ pronto: { apiKey: 'other', secret: 'other' } }),
      ).toEqual({ apiKey: 'other', secret: 'other' });
    },
  );
});

it('ignores a pronto-sales entry', async () => {
  vi.resetModules();
  const app = { apiKey: 'key', secret: 'secret' };

  await expect(
    loadConfig({ 'pronto-sales': app }, 'pronto-sales'),
  ).rejects.toThrow('Invalid environment');
});
