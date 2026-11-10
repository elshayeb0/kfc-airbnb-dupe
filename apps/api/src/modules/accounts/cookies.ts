import type { CookieOptions, Response, Request } from 'express';
export const ACCESS_COOKIE = '__Host-travel_access';
export const REFRESH_COOKIE = '__Host-travel_refresh';
export interface IssuedCredentials { access: string; refresh: string }
function options(maxAge: number): CookieOptions { return { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge }; }
export function writeCredentials(response: Response, credentials: IssuedCredentials): void {
  // Retention exceeds idle expiry plus JWT lifetime; the server still enforces inactivity.
  response.cookie(ACCESS_COOKIE, credentials.access, options(60 * 60 * 1000));
  response.cookie(REFRESH_COOKIE, credentials.refresh, options(60 * 60 * 1000));
}
export function clearCredentials(response: Response): void {
  const clear: CookieOptions = { httpOnly: true, secure: true, sameSite: 'strict', path: '/' };
  response.clearCookie(ACCESS_COOKIE, clear); response.clearCookie(REFRESH_COOKIE, clear);
}
export function readCookie(request: Request, name: string): string {
  const cookies: unknown = request.cookies;
  if (typeof cookies !== 'object' || cookies === null || !(name in cookies)) return '';
  const value: unknown = (cookies as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
}
