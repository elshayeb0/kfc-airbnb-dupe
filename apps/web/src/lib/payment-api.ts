import { changeTravel, readTravel, type BaggagePolicy, type Booking, type BookingKind, type CancellationPolicy, type Summary } from './flight-api';

export interface Payment { id: string; bookingKind: BookingKind; bookingId: string; amountUsdMinor: number; currency: 'USD'; status: 'Pending'|'Processing'|'Succeeded'|'Failed'|'Cancelled'; holdExpiresAt: string }
export interface PaymentSession { payment: Payment; clientSecret: string }
export interface Policies {
  bookingKind: BookingKind; bookingId: string; policyFingerprint: string; acceptedAt: string|null;
  flightPolicy?: CancellationPolicy; baggagePolicies?: BaggagePolicy[];
  hotelPolicy?: CancellationPolicy & {timeZone: string; checkInTime: string; checkOutTime: string};
}
interface HotelInvoice {summary:Summary; rooms:{ room:{roomNumber:string;type:string}; nightCount:number;stayTotalUsdMinor:number }[]}
export interface Invoice { summary: Summary; lines: { label:string; amount:number }[] }
export async function readInvoice(kind: BookingKind, id: string, signal: AbortSignal): Promise<Invoice> {
  if (kind==='Flight') {
    const b=await readTravel<Booking>('/flight-bookings/'+id,signal);
    return {summary:b.summary, lines:b.segments.flatMap(s=>s.charges.map(c=>({label:s.flight.flightNumber+' · '+b.passengers[c.passengerIndex]?.fullName+' · fare and baggage', amount:c.totalUsdMinor})))};
  }
  const b=await readTravel<HotelInvoice>('/hotel-bookings/'+id,signal);
  return {summary:b.summary,lines:b.rooms.map(r=>({label:r.room.type+' · '+r.room.roomNumber+' · '+r.nightCount+' nights',amount:r.stayTotalUsdMinor}))};
}
export async function readMatchedPayment(kind: BookingKind,id:string,paymentId:string,signal:AbortSignal): Promise<Payment> {
  const payment=await readTravel<Payment>('/payments/'+encodeURIComponent(paymentId),signal);
  if (payment.bookingKind!==kind || payment.bookingId!==id) throw new Error('This payment belongs to a different booking.');
  return payment;
}
/** PAY-01/04: the server prices and reconciles one logical payment per booking. */
export function openPayment(kind:BookingKind,id:string,key:string): Promise<PaymentSession> {
  return changeTravel('POST','/payments',{bookingKind:kind,bookingId:id},key);
}
