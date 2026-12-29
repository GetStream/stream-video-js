import type { NextApiHandler, NextApiRequest, NextApiResponse } from 'next';

/** Runs an API route handler and returns what it responded with. */
export const callHandler = async (
  handler: NextApiHandler,
  request: Partial<
    Pick<NextApiRequest, 'method' | 'query' | 'headers' | 'body'>
  > = {},
) => {
  const response = {
    status: 200,
    headers: {} as Record<string, unknown>,
    body: undefined as unknown,
  };
  const res = {
    status: (status: number) => {
      response.status = status;
      return res;
    },
    setHeader: (name: string, value: unknown) => {
      response.headers[name] = value;
      return res;
    },
    json: (body: unknown) => {
      response.body = body;
    },
    send: (body: unknown) => {
      response.body = body;
    },
  };
  await handler(
    { method: 'GET', query: {}, headers: {}, ...request } as NextApiRequest,
    res as unknown as NextApiResponse,
  );
  return response;
};
