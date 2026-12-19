import { z } from 'zod';
import { CATEGORIES } from './data';

export const findSchema = z.object({
  query: z.string().min(2, 'Too short').describe('What to look for'),
  category: z.enum(CATEGORIES.map((c) => c.id) as [string, ...string[]]).describe('Product category'),
  maxPrice: z.number().int().positive().optional(),
});
