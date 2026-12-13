export interface Actor {
  id: string;
  name: string;
  role: 'RegisteredUser' | 'Administrator' | 'AirlineModerator' | 'HotelModerator';
  status: 'Active' | 'Suspended' | 'Deactivated';
  preferredCurrency: string;
  moderatorAssignment: { kind: 'Airline' | 'Hotel'; providerId: string } | null;
  mustChangePassword: boolean;
}

export type ReferenceKind = 'countries' | 'cities' | 'airports' | 'attractions' | 'currencies';

export interface ReferenceItem {
  id: string;
  name: string;
  countryCode?: string;
  cityId?: string;
  timeZone?: string;
  currencyCode?: string;
}

export interface ReferencePage {
  items: ReferenceItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ApiFieldError {
  field: string;
  code: string;
  message: string;
}

interface ApiErrorBody {
  code: string;
  message: string;
  requestId: string;
  details?: string[];
  fieldErrors?: ApiFieldError[];
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string;
  readonly details: string[];
  readonly fieldErrors: readonly ApiFieldError[];

  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code;
    this.requestId = body.requestId;
    this.details = body.details ?? [];
    this.fieldErrors = body.fieldErrors ?? [];
  }
}

const SESSION_LOCK: string = 'giu-airbnb-session-refresh';
function sessionLocks(): LockManager {
  if (!navigator.locks) throw new Error('Session operations require a browser with Web Locks support on localhost or HTTPS.');
  return navigator.locks;
}

/** ACC-08/12: serialize operations that clear the session with concurrent sign-in and refresh. */
export function withSessionLock<T>(operation: () => Promise<T>): Promise<T> {
  return sessionLocks().request(SESSION_LOCK, operation);
}

/** Preserve structured API failures and keep proxy details out of traveler-facing copy. */
export async function readResponse(response: Response): Promise<unknown> {
  if (!response.ok) {
    const contentType: string | null = response.headers.get('content-type');
    if (!contentType?.includes('application/json')) {
      if (process.env.NODE_ENV === 'development') {
        console.warn('Unexpected response from aero API', { status: response.status, contentType });
      }
      throw new Error('This service is temporarily unavailable. Please try again.');
    }
    const body: ApiErrorBody = await response.json() as ApiErrorBody;
    throw new ApiError(response.status, body);
  }
  if (response.status === 204) return null;
  return response.json() as Promise<unknown>;
}

async function post(path: string, payload: object): Promise<unknown> {
  const response: Response = await fetch(`/api${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
  });
  return readResponse(response);
}

/** ACC-01: registration creates an account; signing in remains a separate action. */
export async function register(name: string, email: string, password: string, consent: true): Promise<Actor> {
  return await post('/auth/register', { name, email, password, consent }) as Actor;
}

/** ACC-04: credentials travel only to the same-origin API; cookies remain HttpOnly. */
export async function signIn(email: string, password: string): Promise<Actor> {
  return sessionLocks().request(SESSION_LOCK, async (): Promise<Actor> => await post('/auth/login', { email, password }) as Actor);
}

export interface AuthCapabilities {
  readonly google: boolean;
}

/** Read public authentication availability from the owning backend. */
export async function getAuthCapabilities(
  signal: AbortSignal,
): Promise<AuthCapabilities> {
  const response = await fetch('/api/auth/capabilities', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });

  const result = await readResponse(response);

  if (
    typeof result !== 'object' ||
    result === null ||
    !('google' in result) ||
    typeof result.google !== 'boolean'
  ) {
    throw new Error('Authentication availability is unknown.');
  }

  return {
    google: result.google,
  };
}

export type GoogleAuthIntent = 'sign-in' | 'register';

/** Initiate backend-owned Google authentication without exposing credentials. */
export async function startGoogleAuth(
  intent: GoogleAuthIntent,
  consentAccepted: boolean,
  returnTo: string | null = null,
): Promise<string> {
  const result = await withSessionLock(() =>
    post('/auth/google/start', {
      intent,
      consentAccepted,
      returnTo,
    }),
  );

  if (
    typeof result !== 'object' ||
    result === null ||
    !('authorizationUrl' in result) ||
    typeof result.authorizationUrl !== 'string'
  ) {
    throw new Error('Google sign-in is temporarily unavailable.');
  }

  let destination: URL;

  try {
    destination = new URL(result.authorizationUrl);
  } catch {
    throw new Error('Google sign-in is temporarily unavailable.');
  }

  if (
    destination.origin !== 'https://accounts.google.com' ||
    destination.pathname !== '/o/oauth2/v2/auth' ||
    destination.username ||
    destination.password ||
    destination.hash
  ) {
    throw new Error('Invalid Google authentication destination.');
  }

  return destination.toString();
}

/** Finalize a verified OAuth completion under the shared session lock. */
export async function finalizeGoogleAuth(
  ticket: string,
): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
    throw new Error('Google authentication expired. Please try again.');
  }

  return withSessionLock(async () => {
    const result = await post('/auth/google/finalize', {
      ticket,
    });

    if (
      typeof result !== 'object' ||
      result === null ||
      !('returnTo' in result) ||
      (
        result.returnTo !== null &&
        typeof result.returnTo !== 'string'
      )
    ) {
      throw new Error('Invalid authentication response.');
    }

    // requestActor does not acquire Web Locks.
    // Calling currentActor here could acquire the same lock again.
    const actor = await requestActor();

    if (
      actor.role !== 'RegisteredUser' ||
      actor.status !== 'Active' ||
      actor.mustChangePassword
    ) {
      throw new Error('Google authentication could not be confirmed.');
    }

    return result.returnTo;
  });
}

/** ACC-06: logout revokes the server session before the UI clears its actor. */
export async function signOut(): Promise<void> {
  await sessionLocks().request(SESSION_LOCK, async (): Promise<void> => { await post('/auth/logout', {}); });
}

async function requestActor(): Promise<Actor> {
  const response: Response = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
  return await readResponse(response) as Actor;
}

/** ACC-19: retry once after an explicitly expired access credential, never loop. */
export async function currentActor(): Promise<Actor> {
  try {
    return await requestActor();
  } catch (error: unknown) {
    if (!(error instanceof ApiError) || error.code !== 'ACCESS_EXPIRED') throw error;
    return sessionLocks().request(SESSION_LOCK, async (): Promise<Actor> => {
      // Another tab or StrictMode effect may already have renewed the shared cookies.
      try { return await requestActor(); }
      catch (cause: unknown) {
        if (!(cause instanceof ApiError) || cause.code !== 'ACCESS_EXPIRED') throw cause;
      }
      await post('/auth/refresh', {});
      return requestActor();
    });
  }
}

/** GEN-01: public reference data comes from the owning API, without local substitute data. */
export async function listReference(kind: ReferenceKind, page: number, signal: AbortSignal): Promise<ReferencePage> {
  const response: Response = await fetch(`/api/reference/${kind}?page=${page}`, { signal, cache: 'no-store', credentials: 'same-origin' });
  return await readResponse(response) as ReferencePage;
}
