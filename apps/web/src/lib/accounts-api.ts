import { withSessionLock, type Actor } from './api';
import { getJson, send, withSession } from './community-api';

export interface AuthenticationMethods {
  readonly hasPassword: boolean;
  readonly connectedProviders: readonly 'google'[];
}

export interface ProfileInput { name: string; phone: string | null; preferredCurrency: string }
export interface Profile extends ProfileInput { id: string; email: string; registeredAt: string; role: Actor['role']; status: Actor['status'] }
export interface Favourite { id: string; kind: 'Hotel' | 'Itinerary'; targetId: string; title: string }
export async function saveFavourite(kind: Favourite['kind'], targetId: string, key: string): Promise<Favourite> {
  return await withSession(() => send('POST', '/favourites', { kind, targetId }, { 'Idempotency-Key': key })) as Favourite;
}
export async function removeFavourite(id: string): Promise<void> { await withSession(() => send('DELETE', '/favourites/' + encodeURIComponent(id), { confirmed: true }, {})); }
export async function updateProfile(input: ProfileInput): Promise<Profile> { return await withSession(() => send('PATCH', '/users/me', input, {})) as Profile; }
export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await withSession(() => withSessionLock(() => send('PATCH', '/auth/change-password', {currentPassword, newPassword}, {})));
}
export async function deactivate(): Promise<void> {
  await withSession(() => withSessionLock(() => send('DELETE', '/users/me', { confirmed: true }, {})));
}
export async function requestReset(email: string): Promise<void> { await send('POST', '/auth/forgot-password', {email}, {}); }
export async function resetPassword(
  token: string,
  newPassword: string,
): Promise<void> {
  await withSessionLock(() =>
    send('POST', '/auth/reset-password', {
      token,
      newPassword,
    }, {}),
  );
}
export async function verifyEmail(token: string): Promise<void> { await getJson('/auth/verify-email?' + new URLSearchParams({token}), new AbortController().signal); }
export async function resendVerification(): Promise<void> { await withSession(() => send('POST', '/auth/resend-verification', {}, {})); }
