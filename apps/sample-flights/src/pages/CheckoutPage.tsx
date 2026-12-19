import { useEffect, useState } from 'react';
import { useForm, type UseFormRegister, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../api/client';
import { FARE_CLASSES, type FareClass, type Flight } from '../data/flights';
import { checkoutSchema, last4, type CheckoutValues } from '../checkout/schema';
import { duration, stopsLabel, time } from '../components/FlightCard';

type Step = 'details' | 'review';

function Field({
  name,
  label,
  register,
  errors,
  ...input
}: { name: keyof CheckoutValues; label: string; register: UseFormRegister<CheckoutValues>; errors: FieldErrors<CheckoutValues> } & React.InputHTMLAttributes<HTMLInputElement>) {
  const error = errors[name]?.message;
  return (
    <label>
      {label}
      <input {...input} {...register(name)} aria-invalid={!!error} />
      {error && <span className="error">{error}</span>}
    </label>
  );
}

export function CheckoutPage() {
  const { flightId = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const fare = (FARE_CLASSES.some((f) => f.id === params.get('fare')) ? params.get('fare') : 'basic') as FareClass;
  const passengers = Math.max(1, Number(params.get('passengers')) || 1);

  const [flight, setFlight] = useState<Flight | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('details');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors },
  } = useForm<CheckoutValues>({ resolver: zodResolver(checkoutSchema) });

  useEffect(() => {
    api()
      .getFlight(flightId)
      .then(setFlight)
      .catch((e: Error) => setLoadError(e.message));
  }, [flightId]);

  const onReview = () => setStep('review');

  const confirmAndPay = async () => {
    if (!flight) return;
    const v = getValues();
    setSubmitting(true);
    setSubmitError(null);
    try {
      const booking = await api().createBooking({
        flightId: flight.id,
        fare,
        passenger: { firstName: v.firstName, lastName: v.lastName, dateOfBirth: v.dateOfBirth },
        contact: { email: v.email, phone: v.phone },
        payment: { cardholder: v.cardholder, last4: last4(v.cardNumber) },
      });
      navigate(`/confirmation/${booking.id}`);
    } catch (e) {
      setSubmitError((e as Error).message);
      setSubmitting(false);
    }
  };

  if (loadError)
    return (
      <p role="alert" className="error">
        {loadError}
      </p>
    );
  if (!flight) return <p>Loading flight…</p>;

  const total = flight.fares[fare] * passengers;
  const fareLabel = FARE_CLASSES.find((f) => f.id === fare)!.label;

  return (
    <section>
      <h1>Checkout</h1>
      <div className="steps">
        <span className={step === 'details' ? 'current' : ''}>1. Traveler details</span>
        <span>›</span>
        <span className={step === 'review' ? 'current' : ''}>2. Review &amp; pay</span>
      </div>
      <div className="layout-results" style={{ gridTemplateColumns: '1fr 280px' }}>
        {step === 'details' ? (
          <form className="card grid" onSubmit={handleSubmit(onReview)} noValidate>
            <h2>Passenger</h2>
            <div className="row">
              <Field name="firstName" label="First name" register={register} errors={errors} autoComplete="given-name" />
              <Field name="lastName" label="Last name" register={register} errors={errors} autoComplete="family-name" />
              <Field name="dateOfBirth" label="Date of birth" type="date" register={register} errors={errors} />
            </div>
            <h2>Contact</h2>
            <div className="row">
              <Field name="email" label="Email" type="email" register={register} errors={errors} autoComplete="email" />
              <Field name="phone" label="Phone" type="tel" register={register} errors={errors} autoComplete="tel" />
            </div>
            <h2>Payment</h2>
            <div className="row">
              <Field name="cardholder" label="Name on card" register={register} errors={errors} autoComplete="cc-name" />
              <Field name="cardNumber" label="Card number" inputMode="numeric" register={register} errors={errors} autoComplete="cc-number" />
              <Field name="expiry" label="Expiry (MM/YY)" placeholder="MM/YY" register={register} errors={errors} autoComplete="cc-exp" />
              <Field name="cvc" label="CVC" inputMode="numeric" register={register} errors={errors} autoComplete="cc-csc" />
            </div>
            <div>
              <button type="submit" className="primary">
                Review booking
              </button>
            </div>
          </form>
        ) : (
          <div className="card grid">
            <h2>Review your booking</h2>
            <dl className="grid" style={{ margin: 0 }}>
              <div>
                <dt className="muted">Passenger</dt>
                <dd>
                  {getValues('firstName')} {getValues('lastName')} · born {getValues('dateOfBirth')}
                </dd>
              </div>
              <div>
                <dt className="muted">Contact</dt>
                <dd>
                  {getValues('email')} · {getValues('phone')}
                </dd>
              </div>
              <div>
                <dt className="muted">Payment</dt>
                <dd>Card ending {last4(getValues('cardNumber'))}</dd>
              </div>
            </dl>
            {submitError && (
              <p role="alert" className="error">
                {submitError}
              </p>
            )}
            <div className="row">
              <button type="button" onClick={() => setStep('details')} disabled={submitting}>
                Edit details
              </button>
              <button type="button" className="primary" onClick={confirmAndPay} disabled={submitting} data-frontdoor-confirm="Pay for this booking?">
                {submitting ? 'Processing…' : 'Confirm and pay'}
              </button>
            </div>
          </div>
        )}
        <aside className="card grid">
          <strong>
            {flight.airline} {flight.flightNumber}
          </strong>
          <span>
            {flight.from} → {flight.to} · {flight.departs.slice(0, 10)}
          </span>
          <span className="muted">
            {time(flight.departs)}–{time(flight.arrives)} · {duration(flight.durationMin)} · {stopsLabel(flight.stops)}
          </span>
          <span>
            {fareLabel} fare × {passengers}
          </span>
          <span className="price">Total: ${total}</span>
        </aside>
      </div>
    </section>
  );
}
