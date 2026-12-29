import { StreamClient } from '@stream-io/node-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../pages/api/gcal/[[...callId]]';
import { callHandler } from './callHandler';

const { create, update, call } = vi.hoisted(() => {
  const methods = { create: vi.fn(), update: vi.fn() };
  return { ...methods, call: vi.fn(() => methods) };
});
vi.mock('@stream-io/node-sdk', () => ({
  StreamClient: vi.fn(function () {
    return { video: { call } };
  }),
}));

const authorization = 'Bearer calendar-secret';
const post = (body: unknown = {}, headers = { authorization }) =>
  callHandler(handler, { method: 'POST', body, headers });

describe('calendar integration route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('GCAL_API_SECRET', 'calendar-secret');
    vi.stubEnv('STREAM_API_KEY', 'key');
    vi.stubEnv('STREAM_SECRET_KEY', 'secret');
  });

  it.each([
    ['no header', {}],
    ['another secret', { authorization: 'Bearer other' }],
    ['no scheme', { authorization: 'calendar-secret' }],
    ['an empty secret', { authorization: 'Bearer ' }],
  ])('refuses a request with %s', async (_, headers) => {
    const response = await callHandler(handler, { method: 'POST', headers });

    expect(response.status).toBe(401);
    expect(StreamClient).not.toHaveBeenCalled();
  });

  it.each([undefined, ''])(
    'refuses every request when the secret is %j',
    async (secret) => {
      vi.stubEnv('GCAL_API_SECRET', secret);

      for (const header of [`Bearer ${secret}`, 'Bearer ', authorization]) {
        const response = await post({}, { authorization: header });
        expect(response.status).toBe(401);
      }
      expect(StreamClient).not.toHaveBeenCalled();
    },
  );

  it('only accepts POST and PATCH', async () => {
    expect(
      await callHandler(handler, { headers: { authorization } }),
    ).toMatchObject({ status: 405, headers: { Allow: 'POST, PATCH' } });
    expect(StreamClient).not.toHaveBeenCalled();
  });

  it('creates a call as the integration user', async () => {
    const response = await post({ name: 'Weekly sync' });

    expect(response.status).toBe(200);
    expect(create).toHaveBeenCalledExactlyOnceWith({
      data: {
        created_by: {
          id: 'pronto-gcal',
          name: 'Pronto Calendar Integration',
          role: 'user',
        },
        custom: { name: 'Weekly sync' },
      },
    });
  });

  it.each([
    [undefined, 'Pronto Call'],
    [{ a: 1 }, 'Pronto Call'],
    ['   ', 'Pronto Call'],
    ['a'.repeat(300), 'a'.repeat(255)],
  ])(
    'turns an unusable name into a valid one (case %#)',
    async (name, expected) => {
      await post({ name });

      expect(create).toHaveBeenCalledExactlyOnceWith({
        data: expect.objectContaining({ custom: { name: expected } }),
      });
    },
  );

  it('updates the name of a call', async () => {
    const response = await callHandler(handler, {
      method: 'PATCH',
      headers: { authorization },
      query: { callId: ['123'] },
      body: { name: 'Renamed' },
    });

    expect(response.status).toBe(200);
    expect(call).toHaveBeenCalledWith('default', '123');
    expect(update).toHaveBeenCalledExactlyOnceWith({
      custom: { name: 'Renamed' },
    });
  });

  it('requires a call id for an update', async () => {
    const response = await callHandler(handler, {
      method: 'PATCH',
      headers: { authorization },
      body: { name: 'Renamed' },
    });

    expect(response.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });
});
