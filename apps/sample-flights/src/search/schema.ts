import { z } from 'zod';
import { AIRPORTS } from '../data/flights';

const codes = AIRPORTS.map((a) => a.code) as [string, ...string[]];

export const searchSchema = z
  .object({
    from: z.enum(codes, { error: 'Choose a departure airport' }).describe('Departure airport (IATA code)'),
    to: z.enum(codes, { error: 'Choose a destination' }).describe('Arrival airport (IATA code)'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a travel date').describe('Departure date, YYYY-MM-DD'),
    passengers: z.number({ error: 'Enter number of passengers' }).int().min(1).max(9).describe('Number of passengers (1-9)'),
  })
  .refine((v) => v.from !== v.to, { message: 'Destination must differ from origin', path: ['to'] });

export type SearchValues = z.infer<typeof searchSchema>;
