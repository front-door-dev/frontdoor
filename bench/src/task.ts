/** Benchmark tasks, shared by every agent under test. */
export interface BookingTask {
  id: string;
  from: string;
  to: string;
  date: string;
  passengers: number;
  nonstop: boolean;
  fare: 'basic' | 'standard' | 'flex';
  prompt: string;
}

export const TRAVELER = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  dateOfBirth: '1990-12-10',
  email: 'ada@example.com',
  phone: '+972501234567',
  cardholder: 'Ada Lovelace',
  cardNumber: '4242424242424242',
  expiry: '12/30',
  cvc: '123',
};

const who =
  'Traveler: Ada Lovelace, born 1990-12-10, ada@example.com, +972501234567. ' +
  'Card: Ada Lovelace, 4242424242424242, expiry 12/30, CVC 123.';

const task = (t: Omit<BookingTask, 'prompt'>): BookingTask => ({
  ...t,
  prompt:
    `Book the cheapest ${t.nonstop ? 'nonstop ' : ''}flight from ${t.from} to ${t.to} on ${t.date} ` +
    `for ${t.passengers} adult${t.passengers > 1 ? 's' : ''}, ${t.fare[0]!.toUpperCase()}${t.fare.slice(1)} fare. ${who}`,
});

export const TASKS: BookingTask[] = [
  task({ id: 'tlv-jfk-nonstop', from: 'TLV', to: 'JFK', date: '2027-02-01', passengers: 1, nonstop: true, fare: 'standard' }),
  task({ id: 'tlv-lhr-2pax', from: 'TLV', to: 'LHR', date: '2027-03-01', passengers: 2, nonstop: false, fare: 'basic' }),
  task({ id: 'tlv-cdg-flex', from: 'TLV', to: 'CDG', date: '2027-04-01', passengers: 1, nonstop: false, fare: 'flex' }),
];

export const BOOKING_TASK = TASKS[0]!.prompt;
