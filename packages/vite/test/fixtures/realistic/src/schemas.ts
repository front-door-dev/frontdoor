import { z } from 'zod';

export const searchSchema = z.object({
  from: z.string().length(3),
  to: z.string().length(3),
  depart: z.string().min(1),
});

/** Built per request, like real checkout forms that validate against the travel date. */
export function makeTravelersSchema(travelDate?: string) {
  return z.object({
    travelers: z.array(z.object({ firstName: z.string().min(1), lastName: z.string().min(1) })).refine((l) => !travelDate || l.length > 0),
    email: z.email(),
  });
}

export const paymentSchema = z.object({
  cardNumber: z.string().min(12),
  cvc: z.string().regex(/^\d{3,4}$/),
});
