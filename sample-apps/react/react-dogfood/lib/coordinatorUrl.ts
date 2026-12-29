import type { ParsedUrlQuery } from 'querystring';

const localCoordinatorUrl = 'http://localhost:3030';
const localHosts = ['localhost', '127.0.0.1'];
const streamDomains = ['getstream.io', 'stream-io-api.com'];

const isKnownHost = ({ protocol, hostname }: URL): boolean => {
  if (localHosts.includes(hostname)) {
    return protocol === 'http:' || protocol === 'https:';
  }
  return (
    protocol === 'https:' &&
    streamDomains.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
    )
  );
};

/**
 * Reads the coordinator override from the `use_local_coordinator` and
 * `coordinator_url` query params. Returns the origin of a known host, or
 * `undefined` when the default coordinator should be used.
 */
export const getCoordinatorUrl = (
  query: ParsedUrlQuery,
): string | undefined => {
  if (query['use_local_coordinator'] === 'true') return localCoordinatorUrl;

  const coordinatorUrl = query['coordinator_url'];
  if (typeof coordinatorUrl !== 'string') return undefined;

  try {
    const url = new URL(coordinatorUrl);
    return isKnownHost(url) ? url.origin : undefined;
  } catch {
    return undefined;
  }
};
