import { describe, expect, it } from 'vitest';
import { IR_VERSION } from '@front-door/core';

describe('workspace consumption', () => {
  it('resolves the built @front-door/core alpha', () => {
    expect(IR_VERSION).toBe('0.1');
  });
});
