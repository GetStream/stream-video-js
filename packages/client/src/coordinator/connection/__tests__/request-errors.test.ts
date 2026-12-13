import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import axios, {
  AxiosError,
  CanceledError,
  type InternalAxiosRequestConfig,
} from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { TokenManager } from '@stream-io/coordinator-socket';
import { StreamClient } from '../client';
import { ErrorFromResponse } from '../types';
import { KnownCodes } from '../utils';

const TOKEN = 'secret-user-token';

type Adapter = (config: InternalAxiosRequestConfig) => Promise<unknown>;

const setup = (options: { adapter?: Adapter; baseURL?: string } = {}) => {
  const client = new StreamClient('key', {
    baseURL: options.baseURL ?? 'https://x.io',
  });
  client.user = { id: 'jane' };
  vi.spyOn(client, '_getToken').mockReturnValue(TOKEN);
  if (options.adapter) {
    client.axiosInstance.defaults.adapter = options.adapter as never;
  }
  const error = vi.spyOn(client.logger, 'error');
  const warn = vi.spyOn(client.logger, 'warn');
  const request = () =>
    client.doAxiosRequest(
      'post',
      '/api/v2/video/call',
      { a: 1 },
      { publicEndpoint: true },
    );
  const failure = () =>
    request().then(
      () => expect.unreachable('the request should fail'),
      (err: unknown) => err,
    );
  return { client, error, warn, request, failure };
};

const respondWith =
  (status: number, data: unknown, request?: unknown): Adapter =>
  async (config) => {
    const response = {
      data,
      status,
      statusText: '',
      headers: {},
      config,
      request,
    };
    if (status < 400) return response;
    throw new AxiosError(
      `Request failed with status code ${status}`,
      AxiosError.ERR_BAD_REQUEST,
      config,
      request,
      response,
    );
  };

const show = (value: unknown) =>
  inspect(value, { depth: null, showHidden: true });

describe('StreamClient failed request logging', () => {
  it('sends the token, so the tests below exercise a real leak path', async () => {
    let sentAuthorization: unknown;
    const { request } = setup({
      adapter: async (config) => {
        sentAuthorization = config.headers.Authorization;
        return respondWith(200, {})(config);
      },
    });

    await request();

    expect(sentAuthorization).toBe(TOKEN);
  });

  it('logs an API error without the token', async () => {
    const { failure, error } = setup({
      adapter: respondWith(400, { code: 4, message: 'bad input' }),
    });

    await failure();

    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][1]).toEqual({
      status: 400,
      code: 4,
      message: 'bad input',
      client_request_id: expect.any(String),
    });
    expect(show(error.mock.calls)).not.toContain(TOKEN);
  });

  it('logs a network error without the token', async () => {
    const { failure, error } = setup({
      adapter: async (config) => {
        throw new AxiosError('Network Error', 'ERR_NETWORK', config);
      },
    });

    await failure();

    expect(error.mock.calls[0][1]).toEqual({
      status: undefined,
      code: 'ERR_NETWORK',
      message: 'Network Error',
      client_request_id: expect.any(String),
    });
    expect(show(error.mock.calls)).not.toContain(TOKEN);
  });

  it('logs errors that did not come from axios as they are', async () => {
    const thrown = new Error('adapter crashed');
    const { failure, error } = setup({
      adapter: async () => {
        throw thrown;
      },
    });

    expect(await failure()).toBe(thrown);
    expect(error.mock.calls[0][1]).toBe(thrown);
  });
});

describe('StreamClient failed request errors', () => {
  it('throws an API error whose response carries a redacted Authorization header', async () => {
    const { failure } = setup({
      adapter: respondWith(400, { code: 4, message: 'bad input' }),
    });

    const err = (await failure()) as ErrorFromResponse<unknown>;

    expect(err).toBeInstanceOf(ErrorFromResponse);
    expect(err.message).toBe('Stream error code 4: bad input');
    expect(err.status).toBe(400);
    expect(err.response.config.headers.Authorization).toBe('[REDACTED]');
    expect(err.response.config.headers['x-client-request-id']).toBe(
      err.metadata?.client_request_id,
    );
    expect(err.response.config.url).toBe('/api/v2/video/call');
    expect(err.response.data).toEqual({ code: 4, message: 'bad input' });
    expect(show(err)).not.toContain(TOKEN);
  });

  it('throws a network error that keeps its type and context but not the token', async () => {
    const { failure } = setup({
      adapter: async (config) => {
        throw new AxiosError('Network Error', 'ERR_NETWORK', config);
      },
    });

    const err = (await failure()) as AxiosError & {
      client_request_id?: string;
    };

    expect(axios.isAxiosError(err)).toBe(true);
    expect(err).toBeInstanceOf(AxiosError);
    expect(err.message).toBe('Network Error');
    expect(err.code).toBe('ERR_NETWORK');
    expect(err.stack).toContain('Network Error');
    expect(err.client_request_id).toEqual(expect.any(String));
    expect(err.config?.headers.Authorization).toBe('[REDACTED]');
    expect(show(err)).not.toContain(TOKEN);
  });

  it('keeps a canceled request recognizable as canceled', async () => {
    const { failure } = setup({
      adapter: async (config) => {
        throw new CanceledError(undefined, undefined, config);
      },
    });

    const err = await failure();

    expect(axios.isCancel(err)).toBe(true);
    expect(err).toBeInstanceOf(CanceledError);
    expect(show(err)).not.toContain(TOKEN);
  });

  it('drops the raw request, where React Native keeps the sent headers', async () => {
    const reactNativeXhr = { _headers: { authorization: TOKEN } };
    const { failure } = setup({
      adapter: respondWith(
        400,
        { code: 4, message: 'bad input' },
        reactNativeXhr,
      ),
    });

    const err = (await failure()) as ErrorFromResponse<unknown>;

    expect(err.response.request).toBeUndefined();
    expect(show(err)).not.toContain(TOKEN);
  });

  it('still sends the real token when retrying an expired token', async () => {
    const sent: unknown[] = [];
    const { client, request } = setup({
      adapter: async (config) => {
        sent.push(config.headers.Authorization);
        return sent.length === 1
          ? respondWith(401, {
              code: KnownCodes.TOKEN_EXPIRED,
              message: 'token expired',
            })(config)
          : respondWith(200, {})(config);
      },
    });
    client.tokenManager = new TokenManager(() => TOKEN);
    const refresh = vi.spyOn(client.tokenManager, 'refresh');

    await request();

    expect(sent).toEqual([TOKEN, TOKEN]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('redacts errors from the real Node HTTP adapter', async () => {
    let received: IncomingHttpHeaders | undefined;
    const server = createServer((req, res) => {
      received = req.headers;
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 4, message: 'bad input' }));
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const { failure } = setup({ baseURL: `http://127.0.0.1:${port}` });

      const err = await failure();

      expect(received?.authorization).toBe(TOKEN);
      expect(err).toBeInstanceOf(ErrorFromResponse);
      expect(show(err)).not.toContain(TOKEN);
    } finally {
      server.close();
    }
  });

  it('redacts network errors from the real Node HTTP adapter', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const { failure } = setup({ baseURL: `http://127.0.0.1:${port}` });

    const err = (await failure()) as AxiosError;

    expect(err.code).toBe('ECONNREFUSED');
    expect(err.request).toBeUndefined();
    expect(show(err)).not.toContain(TOKEN);
  });
});
