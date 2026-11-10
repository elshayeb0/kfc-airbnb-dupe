import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject): void => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key): void => {
      if (error) reject(error); else resolve(key);
    });
  });
}
/** ACC-01/GEN-13: random per-password salt with explicit scrypt work factors. */
export async function hashPassword(password: string): Promise<string> {
  const salt: string = randomBytes(16).toString('hex');
  const key: Buffer = await derive(password, salt);
  return `scrypt-v1$${salt}$${key.toString('hex')}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [version, salt, key] = stored.split('$');
  if (version !== 'scrypt-v1' || !salt || !key || !/^[a-f0-9]{128}$/.test(key)) throw new Error('Stored password encoding is invalid');
  const actual: Buffer = await derive(password, salt);
  return timingSafeEqual(Buffer.from(key, 'hex'), actual);
}
export function hashCredential(value: string): string { return createHash('sha256').update(value).digest('hex'); }
