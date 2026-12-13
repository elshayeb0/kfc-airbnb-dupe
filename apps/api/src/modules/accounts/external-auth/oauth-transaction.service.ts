import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import type { Model } from 'mongoose';
import {
  transactionSession,
  type TransactionScope,
} from '../../../database/transaction';
import { ApiException } from '../../../platform/http';
import { safeReturnDestination } from './return-destination';
import {
  registrationConsentAt,
  type RegistrationConsent,
} from '../registration-consent';
import type { OAuthTransactionRecord } from '../persistence/oauth-transaction.schema';
import {
  GoogleAuthProvider,
  GoogleIdentityError,
  type GoogleIdentity,
} from './google-auth.provider';

export const GOOGLE_AUTH_PROVIDER = Symbol('GOOGLE_AUTH_PROVIDER');

export const OAUTH_TRANSACTION_TTL_MS = 10 * 60 * 1000;

export interface StartedOAuthTransaction {
  readonly authorizationUrl: string;
  readonly browserBinding: string;
}

export interface CompletedOAuthTransaction {
  readonly identity: GoogleIdentity;
  readonly registrationConsent: RegistrationConsent | null;
  readonly returnTo: string | null;
}

export interface OAuthCallbackInput {
  readonly state: unknown;
  readonly browserBinding: unknown;
  readonly code: unknown;
}

function randomCredential(): string {
  return randomBytes(32).toString('base64url');
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function validCredential(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length === 43 &&
    /^[A-Za-z0-9_-]+$/.test(value);
}

function invalidTransaction(): ApiException {
  return new ApiException(
    400,
    'GOOGLE_TRANSACTION_INVALID',
    'Google sign-in could not be completed; please try again',
  );
}

/**
 * Owns the browser-bound OAuth handshake.
 * Does not create accounts or issue application sessions.
 */
@Injectable()
export class OAuthTransactionService {
  constructor(
    @InjectModel('OAuthTransaction')
    private readonly transactions: Model<OAuthTransactionRecord>,
    @Inject(GOOGLE_AUTH_PROVIDER)
    private readonly provider: GoogleAuthProvider | null,
  ) {}

  private requireProvider(): GoogleAuthProvider {
    if (!this.provider) {
      throw new ApiException(
        404,
        'NOT_FOUND',
        'Google authentication is not enabled',
      );
    }

    return this.provider;
  }

  async start(
    intent: 'sign-in' | 'register' = 'sign-in',
    consentAccepted: boolean = false,
    returnTo: unknown = null,
  ): Promise<StartedOAuthTransaction> {
    const provider = this.requireProvider();

    if (
      (intent !== 'sign-in' && intent !== 'register') ||
      (intent === 'register' && consentAccepted !== true) ||
      (intent === 'sign-in' && consentAccepted !== false)
    ) {
      throw new ApiException(
        400,
        'REGISTRATION_CONSENT_INVALID',
        'Explicit registration consent is required',
      );
    }

    const state = randomCredential();
    const nonce = randomCredential();
    const browserBinding = randomCredential();
    const codeVerifier = randomCredential();
    const now = new Date();

    const authorizationUrl = provider.authorizationUrl({
      state,
      nonce,
      codeVerifier,
    });

    await this.transactions.create({
      provider: 'google',
      stateDigest: digest(state),
      nonceDigest: digest(nonce),
      browserBindingDigest: digest(browserBinding),
      codeVerifier,
      registrationConsent: intent === 'register'
        ? registrationConsentAt(now)
        : null,
      returnTo: safeReturnDestination(returnTo),
      claimedAt: null,
      createdAt: now,
      expiresAt: new Date(
        now.getTime() + OAUTH_TRANSACTION_TTL_MS,
      ),
    });

    return { authorizationUrl, browserBinding };
  }

  /**
   * Revoke a pending authentication independently of callback progress.
   */
  async invalidate(
    browserBinding: unknown,
    scope?: TransactionScope,
  ): Promise<void> {
    if (!validCredential(browserBinding)) return;

    const session = scope
      ? transactionSession(this.transactions.db, scope)
      : undefined;

    await this.transactions.deleteOne({
      provider: 'google',
      browserBindingDigest: digest(browserBinding),
    }, { session }).exec();
  }

  /**
   * Finalization requires an unexpired, previously claimed lease.
   * Exactly one caller may consume it.
   */
  async reserveStaging(
    browserBinding: unknown,
    scope: TransactionScope,
  ): Promise<boolean> {
    if (!validCredential(browserBinding)) return false;

    const session = transactionSession(
      this.transactions.db,
      scope,
    );

    const now = new Date();

    const result = await this.transactions.updateOne({
      provider: 'google',
      browserBindingDigest: digest(browserBinding),
      claimedAt: { $type: 'date' },
      stagedAt: null,
      expiresAt: { $gt: now },
    }, {
      $set: { stagedAt: now },
    }, {
      session,
      runValidators: true,
    }).exec();

    return result.modifiedCount === 1;
  }

  async consumeLease(
    browserBinding: unknown,
    scope: TransactionScope,
  ): Promise<boolean> {
    if (!validCredential(browserBinding)) return false;

    if (!scope) {
      throw new Error(
        'OAuth lease consumption requires an active transaction scope',
      );
    }

    const session = transactionSession(
      this.transactions.db,
      scope,
    );

    const lease = await this.transactions.findOneAndDelete({
      provider: 'google',
      browserBindingDigest: digest(browserBinding),
      claimedAt: { $type: 'date' },
      stagedAt: { $type: 'date' },
      expiresAt: { $gt: new Date() },
    }, { session })
      .select('_id')
      .lean()
      .exec();

    return lease !== null;
  }

  /**
   * Recover the original destination without granting authentication.
   */
  async retryDestination(
    state: unknown,
    browserBinding: unknown,
  ): Promise<string | null> {
    if (
      !validCredential(state) ||
      !validCredential(browserBinding)
    ) return null;

    const transaction = await this.transactions.findOne({
      provider: 'google',
      stateDigest: digest(state),
      browserBindingDigest: digest(browserBinding),
      expiresAt: { $gt: new Date() },
    })
      .select('returnTo')
      .lean()
      .exec();

    return safeReturnDestination(transaction?.returnTo);
  }

  /**
   * Cancel an unclaimed transaction without interfering
   * with another callback that has already claimed it.
   */
  async cancel(
    state: unknown,
    browserBinding: unknown,
  ): Promise<string | null> {
    if (
      !validCredential(state) ||
      !validCredential(browserBinding)
    ) return null;

    const transaction = await this.transactions.findOneAndDelete({
      provider: 'google',
      stateDigest: digest(state),
      browserBindingDigest: digest(browserBinding),
      claimedAt: null,
      expiresAt: { $gt: new Date() },
    })
      .select('returnTo')
      .lean()
      .exec();

    return safeReturnDestination(transaction?.returnTo);
  }

  async complete(
    input: OAuthCallbackInput,
  ): Promise<CompletedOAuthTransaction> {
    const provider = this.requireProvider();

    if (
      !validCredential(input.state) ||
      !validCredential(input.browserBinding) ||
      typeof input.code !== 'string' ||
      input.code.length === 0 ||
      input.code.length > 4096 ||
      /[^\x21-\x7e]/.test(input.code)
    ) throw invalidTransaction();

    const now = new Date();

    // Atomically claim the callback while retaining the lease.
    const transaction = await this.transactions.findOneAndUpdate({
      provider: 'google',
      stateDigest: digest(input.state),
      browserBindingDigest: digest(input.browserBinding),
      claimedAt: null,
      expiresAt: { $gt: now },
    }, {
      $set: { claimedAt: now },
    }, {
      returnDocument: 'before',
      runValidators: true,
    })
      .select('+nonceDigest +codeVerifier')
      .lean()
      .exec();

    if (!transaction) throw invalidTransaction();

    try {
      const identity = await provider.exchange({
        code: input.code,
        codeVerifier: transaction.codeVerifier,
        nonceDigest: transaction.nonceDigest,
      });

      return {
        identity,
        registrationConsent: transaction.registrationConsent,
        returnTo: safeReturnDestination(transaction.returnTo),
      };
    } catch (error: unknown) {
      if (error instanceof GoogleIdentityError) {
        throw invalidTransaction();
      }

      throw error;
    }
  }
}
