import { describe, expect, it } from 'vitest';
import { checkoutSchema, luhn } from '../src/checkout/schema';

const valid = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  dateOfBirth: '1990-12-10',
  email: 'ada@example.com',
  phone: '+972 50 123 4567',
  cardholder: 'Ada Lovelace',
  cardNumber: '4242 4242 4242 4242',
  expiry: '12/30',
  cvc: '123',
};

const issues = (v: object) => {
  const r = checkoutSchema.safeParse(v);
  return r.success ? {} : Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message]));
};

describe('checkoutSchema', () => {
  it('accepts a valid checkout', () => {
    expect(checkoutSchema.safeParse(valid).success).toBe(true);
  });

  it('validates the Luhn checksum', () => {
    expect(luhn('4242424242424242')).toBe(true);
    expect(luhn('4242424242424241')).toBe(false);
    expect(issues({ ...valid, cardNumber: '4242 4242 4242 4241' })).toEqual({ cardNumber: 'Card number is invalid' });
  });

  it('rejects expired cards and bad formats', () => {
    expect(issues({ ...valid, expiry: '01/20' })).toEqual({ expiry: 'Card has expired' });
    expect(issues({ ...valid, expiry: '13/30' })).toEqual({ expiry: 'Use MM/YY' });
  });

  it('validates contact and traveler fields', () => {
    expect(issues({ ...valid, email: 'nope', phone: '12', firstName: '', dateOfBirth: '2090-01-01', cvc: '1' })).toEqual({
      email: 'Enter a valid email',
      phone: 'Enter a valid phone number',
      firstName: 'First name is required',
      dateOfBirth: 'Date of birth must be in the past',
      cvc: 'CVC is 3 or 4 digits',
    });
  });
});
