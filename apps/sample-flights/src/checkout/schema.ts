import { z } from 'zod';

/** Luhn checksum for card numbers (digits only). */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return digits.length > 0 && sum % 10 === 0;
}

const digitsOnly = (v: string) => v.replace(/[\s-]/g, '');
const today = () => new Date().toISOString().slice(0, 10);

export const checkoutSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').describe('Passenger first name, as on passport'),
  lastName: z.string().trim().min(1, 'Last name is required').describe('Passenger last name, as on passport'),
  dateOfBirth: z
    .string()
    .superRefine((v, ctx) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) ctx.addIssue({ code: 'custom', message: 'Enter your date of birth' });
      else if (v >= today()) ctx.addIssue({ code: 'custom', message: 'Date of birth must be in the past' });
    })
    .describe('Passenger date of birth, YYYY-MM-DD'),
  email: z.email({ error: 'Enter a valid email' }).describe('Contact email for the e-ticket'),
  phone: z.string().regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number').describe('Contact phone number'),
  cardholder: z.string().trim().min(2, 'Name on card is required').describe('Name as printed on the card'),
  cardNumber: z
    .string()
    .refine((v) => /^\d{12,19}$/.test(digitsOnly(v)) && luhn(digitsOnly(v)), 'Card number is invalid')
    .describe('Payment card number'),
  expiry: z
    .string()
    .superRefine((v, ctx) => {
      const m = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(v);
      if (!m) return void ctx.addIssue({ code: 'custom', message: 'Use MM/YY' });
      const now = new Date();
      const yy = now.getFullYear() % 100;
      const exp = Number(m[2]) * 12 + Number(m[1]);
      if (exp < yy * 12 + now.getMonth() + 1) ctx.addIssue({ code: 'custom', message: 'Card has expired' });
    })
    .describe('Card expiry, MM/YY'),
  cvc: z.string().regex(/^\d{3,4}$/, 'CVC is 3 or 4 digits').describe('Card security code'),
});

export type CheckoutValues = z.infer<typeof checkoutSchema>;

export const last4 = (cardNumber: string) => digitsOnly(cardNumber).slice(-4);
