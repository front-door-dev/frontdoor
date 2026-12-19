import { describe, expect, it } from 'vitest';
import { validateInput } from '../src/input';
import type { ObjectJsonSchema } from '../src/ir';

const schema: ObjectJsonSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', minLength: 2, maxLength: 10, pattern: '^[a-z ]+$' },
    size: { type: 'string', enum: ['s', 'm'] },
    qty: { type: 'integer', minimum: 1, maximum: 9 },
    price: { type: 'number', exclusiveMinimum: 0 },
    express: { type: 'boolean' },
    tags: { type: 'array', items: { type: 'string' }, minItems: 1 },
    note: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    email: { type: 'string', format: 'email' },
  },
  required: ['query'],
  additionalProperties: false,
};

describe('validateInput', () => {
  it('accepts valid input', () => {
    expect(validateInput(schema, { query: 'red boots', size: 'm', qty: 2, price: 1.5, express: true, tags: ['a'], note: null, email: 'a@b.co' })).toEqual([]);
  });

  it('reports every problem with a JSON-pointer-ish path', () => {
    expect(validateInput(schema, { size: 'xl', qty: 2.5, price: 0, express: 'yes', tags: [], extra: 1, email: 'nope' })).toEqual([
      'query: required',
      'size: must be one of "s", "m"',
      'qty: must be an integer',
      'price: must be > 0',
      'express: must be boolean',
      'tags: must have at least 1 item(s)',
      'email: must be a valid email',
      'extra: unknown property',
    ]);
    expect(validateInput(schema, { query: 'A' })).toEqual(['query: must be at least 2 characters', 'query: must match ^[a-z ]+$']);
    expect(validateInput(schema, { query: 'ok', qty: 10, tags: [1], note: 3 })).toEqual(['qty: must be ≤ 9', 'tags/0: must be string', 'note: does not match any allowed schema']);
  });

  it('requires an object', () => {
    expect(validateInput(schema, 'x' as never)).toEqual(['(input): must be an object']);
  });
});
