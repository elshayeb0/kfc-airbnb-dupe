import { createHash, timingSafeEqual } from 'node:crypto';
import { isEmail } from 'class-validator';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import type { GoogleAuthConfig } from '../../../platform/config';

type EnabledGoogleConfig = Extract<GoogleAuthConfig, { enabled: true }>;

export interface GoogleIdentity {
  readonly provider: 'google';
  readonly providerSubject: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly authoritativeEmail: boolean;
  readonly name: string | null;
}

export interface GoogleAuthorizationRequest {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
}

export interface GoogleCallbackRequest {
  readonly code: string;
  readonly codeVerifier: string;
  readonly nonceDigest: string;
}

export class GoogleIdentityError extends Error {
  constructor() {
    super('Google authentication could not be verified');
    this.name = 'GoogleIdentityError';
  }
}

const randomValuePattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const digestPattern = /^[a-f0-9]{64}$/;

function matchesNonce(nonce: unknown, expected: string): boolean {
  if (
    typeof nonce !== 'string' ||
    !randomValuePattern.test(nonce) ||
    !digestPattern.test(expected)
  ) return false;

  const received = createHash('sha256').update(nonce).digest();

  return timingSafeEqual(received, Buffer.from(expected, 'hex'));
}

/**
 * Google OpenID Connect adapter.
 * No application sessions, account persistence or provider token storage.
 */
export class GoogleAuthProvider {
  private readonly client: OAuth2Client;

  constructor(private readonly config: EnabledGoogleConfig) {
    this.client = new OAuth2Client({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: config.redirectUri,
    });
  }

  authorizationUrl(input: GoogleAuthorizationRequest): string {
    if (
      !randomValuePattern.test(input.state) ||
      !randomValuePattern.test(input.nonce) ||
      !verifierPattern.test(input.codeVerifier)
    ) throw new GoogleIdentityError();

    const challenge = createHash('sha256')
      .update(input.codeVerifier)
      .digest('base64url');

    const url = new URL(this.client.generateAuthUrl({
      access_type: 'online',
      response_type: 'code',
      scope: ['openid', 'email', 'profile'],
      state: input.state,
      code_challenge: challenge,
      code_challenge_method: CodeChallengeMethod.S256,
      prompt: 'select_account',
      redirect_uri: this.config.redirectUri,
    }));

    url.searchParams.set('nonce', input.nonce);

    return url.toString();
  }

  async exchange(input: GoogleCallbackRequest): Promise<GoogleIdentity> {
    if (
      !input.code ||
      input.code.length > 4096 ||
      !verifierPattern.test(input.codeVerifier) ||
      !digestPattern.test(input.nonceDigest)
    ) throw new GoogleIdentityError();

    try {
      const { tokens } = await this.client.getToken({
        code: input.code,
        codeVerifier: input.codeVerifier,
        redirect_uri: this.config.redirectUri,
      });

      if (!tokens.id_token) throw new GoogleIdentityError();

      const ticket = await this.client.verifyIdToken({
        idToken: tokens.id_token,
        audience: this.config.clientId,
      });

      const payload = ticket.getPayload();

      if (!payload) throw new GoogleIdentityError();

      const nonce: unknown = 'nonce' in payload
        ? payload.nonce
        : undefined;

      if (!matchesNonce(nonce, input.nonceDigest)) {
        throw new GoogleIdentityError();
      }

      if (
        typeof payload.sub !== 'string' ||
        !/^[\x21-\x7e]{1,255}$/.test(payload.sub) ||
        !['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss) ||
        payload.aud !== this.config.clientId ||
        (payload.azp !== undefined && payload.azp !== this.config.clientId)
      ) throw new GoogleIdentityError();

      const email = typeof payload.email === 'string' &&
        payload.email.length <= 254 &&
        isEmail(payload.email)
        ? payload.email
        : null;

      const emailVerified = email !== null &&
        payload.email_verified === true;

      const authoritativeEmail = emailVerified &&
        email !== null &&
        (
          email.toLowerCase().endsWith('@gmail.com') ||
          (typeof payload.hd === 'string' && payload.hd.length > 0)
        );

      const name = typeof payload.name === 'string'
        ? payload.name.trim().slice(0, 100) || null
        : null;

      return {
        provider: 'google',
        providerSubject: payload.sub,
        email,
        emailVerified,
        authoritativeEmail,
        name,
      };
    } catch {
      // Never propagate provider errors containing credentials or tokens.
      throw new GoogleIdentityError();
    }
  }
}
