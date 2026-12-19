import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate } from 'react-router';
import type { z } from 'zod';
import { findSchema } from '../schema';

export function HomePage() {
  const navigate = useNavigate();
  const { register, handleSubmit } = useForm<z.infer<typeof findSchema>>({ resolver: zodResolver(findSchema) });
  const onFind = (v: z.infer<typeof findSchema>) => navigate(`/products?q=${v.query}`);
  return (
    <form onSubmit={handleSubmit(onFind)}>
      <input {...register('query')} />
      <button type="submit">Find products</button>
    </form>
  );
}
