import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import type { Model } from 'mongoose';
import {
  runDatabaseTransaction,
  transactionSession,
  type TransactionScope,
} from '../../../database/transaction';
import { ApiException } from '../../../platform/http';
import type {
  OAuthCompletionRecord,
} from '../persistence/oauth-completion.schema';
import {
  OAuthTransactionService,
  type OAuthCallbackInput,
  type CompletedOAuthTransaction,
} from './oauth-transaction.service';
import { safeReturnDestination } from './return-destination';

export const OAUTH_COMPLETION_TTL_MS = 2 * 60 * 1000;

export interface OAuthFinalizationInput {
  readonly ticket: unknown;
  readonly browserBinding: unknown;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function validCredential(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length === 43 &&
    /^[A-Za-z0-9_-]+$/.test(value);
}

function invalidCompletion(): ApiException {
  return new ApiException(
    400,
    'GOOGLE_COMPLETION_INVALID',
    'Google authentication expired or was superseded; please try again',
  );
}

/**
 * Stages verified identities without issuing application credentials.
 * Finalization consumes the staged identity exactly once.
 */
@Injectable()
export class OAuthCompletionService {
  constructor(
    @InjectModel('OAuthCompletion')
    private readonly completions: Model<OAuthCompletionRecord>,
    private readonly transactions: OAuthTransactionService,
  ) {}

  async invalidate(
    browserBinding: string,
    scope: TransactionScope,
  ): Promise<void> {
    if (!validCredential(browserBinding)) return;

    const session = transactionSession(
      this.completions.db,
      scope,
    );

    await this.completions.deleteMany({
      browserBindingDigest: digest(browserBinding),
    }, { session }).exec();

    await this.transactions.invalidate(
      browserBinding,
      scope,
    );
  }

  async stage(
    input: OAuthCallbackInput,
  ): Promise<{ ticket: string; returnTo: string | null }> {
    if (!validCredential(input.browserBinding)) {
      throw invalidCompletion();
    }

    const completed = await this.transactions.complete(input);
    const returnTo = safeReturnDestination(completed.returnTo);

    const ticket = randomBytes(32).toString('base64url');
    const now = new Date();

    const browserBindingDigest = digest(
      input.browserBinding,
    );

    await runDatabaseTransaction(
      this.completions.db,
      async scope => {
        const session = transactionSession(
          this.completions.db,
          scope,
        );

        const reserved = await this.transactions.reserveStaging(
          input.browserBinding,
          scope,
        );

        if (!reserved) throw invalidCompletion();

        await this.completions.create([{
          ticketDigest: digest(ticket),
          browserBindingDigest,
          identity: completed.identity,
          registrationConsent: completed.registrationConsent,
          returnTo,
          createdAt: now,
          expiresAt: new Date(
            now.getTime() + OAUTH_COMPLETION_TTL_MS,
          ),
        }], { session });
      },
    );

    return { ticket, returnTo };
  }

  async consume(
    input: OAuthFinalizationInput,
    scope: TransactionScope,
  ): Promise<CompletedOAuthTransaction> {
    if (
      !validCredential(input.ticket) ||
      !validCredential(input.browserBinding)
    ) {
      throw invalidCompletion();
    }

    if (!scope) {
      throw new Error(
        'OAuth completion consumption requires an active transaction scope',
      );
    }

    const session = transactionSession(
      this.completions.db,
      scope,
    );

    const completion = await this.completions.findOneAndDelete({
      ticketDigest: digest(input.ticket),
      browserBindingDigest: digest(input.browserBinding),
      expiresAt: { $gt: new Date() },
    }, { session })
      .select('+identity')
      .lean()
      .exec();

    if (!completion) throw invalidCompletion();

    const leaseConsumed = await this.transactions.consumeLease(
      input.browserBinding,
      scope,
    );

    if (!leaseConsumed) throw invalidCompletion();

    return {
      identity: completion.identity,
      registrationConsent: completion.registrationConsent,
      returnTo: safeReturnDestination(completion.returnTo),
    };
  }
}
