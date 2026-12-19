import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from '../src/index';

describe('@front-door/bench', () => {
  it('exports its package name', () => {
    expect(PACKAGE_NAME).toBe('@front-door/bench');
  });
});
