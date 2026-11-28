import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { EmailPayloadRecord } from './persistence/email-outbox.schema';

const algorithm = 'aes-256-gcm' as const;

/** GEN-01-B: the queued payload could not be opened (wrong key or tampered data); never retried with a guess. */
export class EmailPayloadIntegrityError extends Error {
  constructor() {
    super('Queued email payload failed authentication');
    this.name = 'EmailPayloadIntegrityError';
  }
}

/** GEN-01-B: encrypt a token-bearing payload with the server-only 32-byte key; a fresh 12-byte IV per message. */
export function sealEmailPayload(key: Buffer, fields: Readonly<Record<string, string>>): EmailPayloadRecord {
  if (key.length !== 32) throw new RangeError('The email payload key must be 32 bytes');
  const iv: Buffer = randomBytes(12);
  const cipher = createCipheriv(algorithm, key, iv);
  const ciphertext: Buffer = Buffer.concat([cipher.update(JSON.stringify(fields), 'utf8'), cipher.final()]);
  return { protection: 'Sealed', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: ciphertext.toString('base64') };
}

/** GEN-01-B: a non-secret payload of safe minimal facts, stored as plain JSON. */
export function openEmailPayloadRecord(fields: Readonly<Record<string, string>>): EmailPayloadRecord {
  return { protection: 'Open', iv: null, tag: null, data: JSON.stringify(fields) };
}

function stringFields(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new EmailPayloadIntegrityError();
  const entries: Array<[string, unknown]> = Object.entries(value);
  if (!entries.every(([, field]: [string, unknown]): boolean => typeof field === 'string')) throw new EmailPayloadIntegrityError();
  return Object.fromEntries(entries) as Readonly<Record<string, string>>;
}

/** GEN-01-B: read a queued payload; a sealed one needs the key and fails closed on any authentication error. */
export function readEmailPayload(key: Buffer | null, payload: EmailPayloadRecord): Readonly<Record<string, string>> {
  if (payload.protection === 'Open') return stringFields(JSON.parse(payload.data));
  if (key === null || payload.iv === null || payload.tag === null) throw new EmailPayloadIntegrityError();
  try {
    const decipher = createDecipheriv(algorithm, key, Buffer.from(payload.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    const plain: string = Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString('utf8');
    return stringFields(JSON.parse(plain));
  } catch {
    throw new EmailPayloadIntegrityError();
  }
}
