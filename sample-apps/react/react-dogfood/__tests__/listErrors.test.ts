import { describe, expect, it } from 'vitest';
import { isPermissionDenied } from '../helpers/listErrors';

const refused = { status: 403, code: 17, message: 'not allowed' };

describe('isPermissionDenied', () => {
  it.each([
    [refused, true],
    [Object.assign(new Error('not allowed'), { code: 17 }), true],
    [{ status: 403, code: 5 }, false],
    [new Error('offline'), false],
    [undefined, false],
  ])('%o: %s', (error, expected) => {
    expect(isPermissionDenied(error)).toBe(expected);
  });
});
