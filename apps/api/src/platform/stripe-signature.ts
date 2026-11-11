import { createHmac, timingSafeEqual } from 'node:crypto';

export class StripeSignatureError extends Error {
  constructor(message: string) { super(message); this.name = 'StripeSignatureError'; }
}
/** PAY-01: authenticate the exact raw bytes with a fresh provider timestamp; event settlement remains Payments work. */
export function verifyStripeSignature(rawBody: Buffer, signature: string, secret: string, nowEpochSeconds: number): void {
  const components: string[] = signature.split(',').map((component: string): string => component.trim());
  const timestamps: string[] = components.filter((component: string): boolean => component.startsWith('t=')).map((component: string): string => component.slice(2));
  const signatures: string[] = components.filter((component: string): boolean => component.startsWith('v1=')).map((component: string): string => component.slice(3));
  const timestamp: string | undefined = timestamps[0];
  if (timestamps.length !== 1 || timestamp === undefined || !/^(0|[1-9]\d*)$/.test(timestamp) || signatures.length === 0) {
    throw new StripeSignatureError('Stripe-Signature requires one timestamp and at least one v1 signature.');
  }
  const eventEpochSeconds: number = Number(timestamp);
  if (!Number.isSafeInteger(eventEpochSeconds) || !Number.isSafeInteger(nowEpochSeconds) || Math.abs(nowEpochSeconds - eventEpochSeconds) > 300) {
    throw new StripeSignatureError('Stripe-Signature timestamp must be within 300 seconds of server UTC time.');
  }
  const expected: Buffer = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
  const matches: boolean = signatures.some((candidate: string): boolean => /^[a-fA-F0-9]{64}$/.test(candidate) && timingSafeEqual(Buffer.from(candidate, 'hex'), expected));
  if (!matches) throw new StripeSignatureError('Stripe-Signature does not authenticate the raw request body.');
}
