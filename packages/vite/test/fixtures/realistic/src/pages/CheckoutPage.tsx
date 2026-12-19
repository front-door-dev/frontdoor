import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '../ui/Button';
import { makeTravelersSchema, paymentSchema } from '../schemas';

function TravelersForm({ date, onDone }: { date: string; onDone: () => void }) {
  const { register, control, handleSubmit } = useForm({ resolver: zodResolver(makeTravelersSchema(date)), defaultValues: { travelers: [{ firstName: '', lastName: '' }], email: '' } });
  const { fields } = useFieldArray({ control, name: 'travelers' });
  return (
    <form onSubmit={handleSubmit(onDone)}>
      {fields.map((f, i) => (
        <div key={f.id}>
          <input {...register(`travelers.${i}.firstName`)} />
          <input {...register(`travelers.${i}.lastName`)} />
        </div>
      ))}
      <input {...register('email')} />
      <Button type="submit">Continue to seats</Button>
    </form>
  );
}

function PaymentForm({ total, onPay }: { total: number; onPay: () => void }) {
  const { register, handleSubmit } = useForm({ resolver: zodResolver(paymentSchema) });
  return (
    <form onSubmit={handleSubmit(onPay)}>
      <input {...register('cardNumber')} />
      <input {...register('cvc')} />
      <Button type="submit">Pay ${total}</Button>
    </form>
  );
}

export default function CheckoutPage() {
  return (
    <>
      <TravelersForm date="2027-01-01" onDone={() => undefined} />
      <PaymentForm total={100} onPay={() => undefined} />
    </>
  );
}
