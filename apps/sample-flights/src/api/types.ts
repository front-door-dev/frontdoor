import type { FareClass, Flight } from '../data/flights';

export interface SearchParams {
  from: string;
  to: string;
  date: string;
}

export interface BookingRequest {
  flightId: string;
  fare: FareClass;
  passenger: { firstName: string; lastName: string; dateOfBirth: string };
  contact: { email: string; phone: string };
  payment: { cardholder: string; last4: string };
}

export interface Booking extends BookingRequest {
  id: string;
  flight: Flight;
  total: number;
  createdAt: string;
}
