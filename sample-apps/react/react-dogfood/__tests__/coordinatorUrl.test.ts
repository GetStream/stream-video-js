import { describe, expect, it } from 'vitest';
import { getCoordinatorUrl } from '../lib/coordinatorUrl';

describe('getCoordinatorUrl', () => {
  it('returns undefined when no override is requested', () => {
    expect(getCoordinatorUrl({})).toBeUndefined();
  });

  it.each([
    ['http://localhost:3030'],
    ['https://localhost:3030'],
    ['http://localhost'],
    ['http://127.0.0.1:3030'],
    ['https://127.0.0.1'],
  ])('accepts the local host %s', (url) => {
    expect(getCoordinatorUrl({ coordinator_url: url })).toBe(url);
  });

  it.each([
    ['https://getstream.io'],
    ['https://video.stream-io-api.com'],
    ['https://a.b.stream-io-api.com'],
    ['https://video.stream-io-api.com:8443'],
  ])('accepts the Stream host %s', (url) => {
    expect(getCoordinatorUrl({ coordinator_url: url })).toBe(url);
  });

  it('compares host names without regard to case', () => {
    expect(
      getCoordinatorUrl({ coordinator_url: 'https://Video.Stream-IO-API.com' }),
    ).toBe('https://video.stream-io-api.com');
  });

  it.each([
    ['https://video.stream-io-api.com/'],
    ['https://video.stream-io-api.com/some/path?a=b#c'],
    ['https://example.com@video.stream-io-api.com'],
  ])('returns only the origin of %s', (url) => {
    expect(getCoordinatorUrl({ coordinator_url: url })).toBe(
      'https://video.stream-io-api.com',
    );
  });

  it.each([
    ['https://example.com'],
    ['https://getstream.io.example.com'],
    ['https://stream-io-api.com.example.com'],
    ['https://examplegetstream.io'],
    ['https://example-stream-io-api.com'],
    ['https://localhost.example.com'],
    ['https://127.0.0.1.example.com'],
    ['https://localhost@example.com'],
    ['https://localhost:3030@example.com'],
    ['https://getstream.io@example.com'],
    ['https://example.com/getstream.io'],
    ['https://example.com?getstream.io'],
    ['https://example.com#.getstream.io'],
    ['https://example.com\\@getstream.io'],
    ['//example.com'],
  ])('ignores the unknown host in %s', (url) => {
    expect(getCoordinatorUrl({ coordinator_url: url })).toBeUndefined();
  });

  it.each([
    ['http://video.stream-io-api.com'],
    ['ws://localhost:3030'],
    ['ftp://localhost'],
    ['wss://video.stream-io-api.com'],
  ])('ignores the unsupported protocol in %s', (url) => {
    expect(getCoordinatorUrl({ coordinator_url: url })).toBeUndefined();
  });

  it.each([
    [''],
    ['localhost:3030'],
    ['video.stream-io-api.com'],
    ['https://'],
  ])('ignores %j, which is not a complete URL', (url) => {
    expect(getCoordinatorUrl({ coordinator_url: url })).toBeUndefined();
  });

  it('ignores a repeated param', () => {
    expect(
      getCoordinatorUrl({
        coordinator_url: ['http://localhost:3030', 'http://localhost:3031'],
      }),
    ).toBeUndefined();
  });

  it('prefers the local coordinator when requested', () => {
    expect(
      getCoordinatorUrl({
        use_local_coordinator: 'true',
        coordinator_url: 'https://video.stream-io-api.com',
      }),
    ).toBe('http://localhost:3030');
  });

  it.each([['false'], [''], [['true', 'true']]])(
    'does not use the local coordinator for %j',
    (value) => {
      expect(
        getCoordinatorUrl({ use_local_coordinator: value }),
      ).toBeUndefined();
    },
  );
});
