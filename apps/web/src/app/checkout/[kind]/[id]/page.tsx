import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { BookingCheckout } from '../../../../features/checkout/checkout';

export const metadata: Metadata = { title:'Booking checkout', referrer:'no-referrer', robots:{index:false,follow:false} };
export default async function CheckoutPage({params,searchParams}: {params:Promise<{kind:string;id:string}>;searchParams:Promise<Record<string,string|string[]|undefined>>}):Promise<ReactElement>{
  const {kind,id}=await params;
  if ((kind!=='Flight' && kind!=='Hotel') || !/^[a-f\d]{24}$/i.test(id)) notFound();
  const query=await searchParams;
  const initialPayment=typeof query.payment==='string' && /^[a-f\d]{24}$/i.test(query.payment)?query.payment:null;
  if ('payment_intent_client_secret' in query || 'payment_intent' in query || 'redirect_status' in query) redirect('/checkout/'+kind+'/'+id+(initialPayment?'?payment='+initialPayment:''));
  return <BookingCheckout kind={kind} id={id} initialPayment={initialPayment}/>;
}
