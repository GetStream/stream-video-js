import { describe, expect, it, vi } from 'vitest';
import { resolveAppEnvironment } from '../context/AppEnvironmentContext';

describe('resolveAppEnvironment', () => {
  it.each([
    ['pronto', '?environment=demo', 'demo'],
    ['pronto', '', 'pronto'],
    ['demo', '?environment=pronto-sales', 'pronto-sales'],
    [undefined, '', 'demo'],
    ['pronto-sales', '', 'pronto-sales'],
    ['pronto-sales', '?environment=demo', 'pronto-sales'],
  ])('on %s with %j: %s', (deployment, search, expected) => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
    expect(resolveAppEnvironment(search)).toBe(expected);
  });
});
