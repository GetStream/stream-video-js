import { describe, expect, it, vi } from 'vitest';
import {
  isAutomaticGuestSignInAllowed,
  isPublicEnvironment,
  isStaffOnlyDeployment,
  resolveSessionIdentity,
} from '../lib/tokenPolicy';

const guest = { stream: false, streamUserId: 'guest1' };
const employee = { stream: true, streamUserId: 'jane' };

describe('isPublicEnvironment', () => {
  it.each([
    ['pronto', undefined, true],
    ['pronto', 'false', true],
    ['pronto', 'true', false],
    ['pronto-staging', undefined, true],
    ['pronto-staging', 'true', false],
    ['demo', undefined, false],
    ['pronto-sales', undefined, false],
    [undefined, undefined, false],
  ])(
    'pronto and pronto-staging on %s with STAFF_ONLY_SIGN_IN=%s: %s',
    (deployment, setting, expected) => {
      vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
      vi.stubEnv('STAFF_ONLY_SIGN_IN', setting);
      expect(isPublicEnvironment('pronto')).toBe(expected);
      expect(isPublicEnvironment('pronto-staging')).toBe(expected);
    },
  );

  it.each([
    ['pronto-sales'],
    ['staging'],
    ['added-later'],
    [''],
    [undefined],
    [['demo']],
  ] as unknown[][])('%j is not public', (environment) => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto');
    expect(isPublicEnvironment(environment)).toBe(false);
  });

  it.each(['demo', 'livestream'])('%s is public', (environment) => {
    expect(isPublicEnvironment(environment)).toBe(true);
  });
});

describe('isStaffOnlyDeployment', () => {
  it.each([
    ['pronto', 'true', true],
    ['pronto-staging', 'true', true],
    ['pronto', undefined, false],
    ['pronto', '', false],
    ['pronto', 'false', false],
    ['pronto-staging', undefined, false],
    ['pronto-sales', 'true', false],
    ['demo', 'true', false],
    [undefined, 'true', false],
  ])('%s with STAFF_ONLY_SIGN_IN=%s: %s', (deployment, setting, expected) => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
    vi.stubEnv('STAFF_ONLY_SIGN_IN', setting);
    expect(isStaffOnlyDeployment()).toBe(expected);
  });
});

describe('isAutomaticGuestSignInAllowed', () => {
  it.each([
    ['pronto', 'production', undefined, false],
    ['pronto-staging', 'production', undefined, false],
    ['pronto', 'preview', undefined, true],
    ['pronto', 'preview', 'true', false],
    ['demo', 'production', undefined, true],
    ['pronto-sales', 'production', undefined, true],
  ])(
    '%s on Vercel %s with STAFF_ONLY_SIGN_IN=%s: %s',
    (deployment, vercelEnv, setting, expected) => {
      vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
      vi.stubEnv('VERCEL_ENV', vercelEnv);
      vi.stubEnv('STAFF_ONLY_SIGN_IN', setting);
      expect(isAutomaticGuestSignInAllowed()).toBe(expected);
    },
  );
});

describe('resolveSessionIdentity', () => {
  it.each([
    [{}, { environment: 'pronto', userId: 'guest1' }],
    [{ user_id: 'x' }, { environment: 'pronto', userId: 'x' }],
    [
      { environment: 'pronto-staging' },
      { environment: 'pronto-staging', userId: 'guest1' },
    ],
    [{ environment: 'pronto-sales' }, undefined],
    [{ environment: 'added-later' }, undefined],
  ])(
    'lets a guest use pronto and pronto-staging by default, query %j',
    (query, expected) => {
      vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto');
      expect(resolveSessionIdentity(guest, query)).toEqual(expected);
    },
  );

  it.each([
    [
      'pronto-sales',
      guest,
      { user_id: 'x' },
      { environment: 'pronto', userId: 'guest1' },
    ],
    [
      'pronto-sales',
      employee,
      { user_id: 'x' },
      { environment: 'pronto', userId: 'jane' },
    ],
    [
      'pronto-sales',
      guest,
      { environment: 'demo' },
      { environment: 'pronto', userId: 'guest1' },
    ],
    [
      'pronto',
      guest,
      { user_id: 'x' },
      { environment: 'pronto', userId: 'guest1' },
    ],
    [
      'pronto',
      employee,
      { user_id: 'x' },
      { environment: 'pronto', userId: 'x' },
    ],
    [
      'pronto',
      guest,
      { user_id: 'x', environment: 'demo' },
      { environment: 'demo', userId: 'x' },
    ],
    ['pronto', employee, { environment: 'pronto-sales' }, undefined],
    ['demo', guest, { user_id: 'x' }, { environment: 'pronto', userId: 'x' }],
    ['demo', guest, { environment: 'pronto-sales' }, undefined],
    ['demo', guest, { environment: 'pronto-staging' }, undefined],
    ['pronto', guest, { environment: 'pronto-staging' }, undefined],
    ['demo', guest, { environment: 'added-later' }, undefined],
    [
      'pronto',
      employee,
      { environment: 'added-later' },
      { environment: 'added-later', userId: 'jane' },
    ],
    [
      'pronto',
      employee,
      { environment: 'pronto-staging' },
      { environment: 'pronto-staging', userId: 'jane' },
    ],
    [
      'demo',
      guest,
      { user_id: ['a', 'b'] },
      { environment: 'pronto', userId: 'guest1' },
    ],
    [
      'demo',
      guest,
      { environment: ['demo', 'pronto-sales'] },
      { environment: 'pronto', userId: 'guest1' },
    ],
    [
      'demo',
      guest,
      { user_id: 'Jane Doe' },
      { environment: 'pronto', userId: 'jane_doe' },
    ],
  ])(
    '%s deployment when staff-only, session %j, query %j',
    (deployment, sessionUser, query, expected) => {
      vi.stubEnv('STAFF_ONLY_SIGN_IN', 'true');
      vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', deployment);
      expect(resolveSessionIdentity(sessionUser, query)).toEqual(expected);
    },
  );

  it('allows overrides in local development', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto');
    vi.stubEnv('STAFF_ONLY_SIGN_IN', 'true');
    vi.stubEnv('NODE_ENV', 'development');
    expect(resolveSessionIdentity(guest, { user_id: 'x' })).toEqual({
      environment: 'pronto',
      userId: 'x',
    });
  });

  it('never allows overrides on pronto-sales, also in local development', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', 'pronto-sales');
    vi.stubEnv('NODE_ENV', 'development');
    expect(resolveSessionIdentity(guest, { user_id: 'x' })).toEqual({
      environment: 'pronto',
      userId: 'guest1',
    });
  });

  it('limits overrides when the deployment has no name', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_ENVIRONMENT', undefined);
    expect(resolveSessionIdentity(guest, { user_id: 'x' })).toEqual({
      environment: 'pronto',
      userId: 'guest1',
    });
  });
});
