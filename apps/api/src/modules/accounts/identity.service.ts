import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { isEmail } from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, transactionSession, type TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { openEmailPayloadRecord, sealEmailPayload } from '../shared/email-payload-crypto';
import { EmailOutboxWriter } from '../shared/email-outbox.writer';
import type { Actor } from './actor';
import { identityTokenPattern } from './identity.dto';
import { hashPassword } from './passwords';
import type { IdentityTokenPurpose, IdentityTokenRecord } from './persistence/identity-token.schema';
import type { SessionRecord } from './persistence/session.schema';
import type { UserRecord } from './persistence/user.schema';

/** ACC-02: verification links live 24 hours (owner-approved design on #24). */
export const VERIFICATION_TOKEN_TTL_MILLISECONDS: number = 24 * 60 * 60 * 1000;
/** ACC-02: a new verification email at most once a minute per account. */
export const VERIFICATION_RESEND_COOLDOWN_MILLISECONDS: number = 60 * 1000;
/** ACC-07: reset links expire after exactly 30 minutes (workbook). */
export const RESET_TOKEN_TTL_MILLISECONDS: number = 30 * 60 * 1000;
/** ACC-07: at most one new reset email a minute per account; extra requests get the same 202 and send nothing. */
export const RESET_REQUEST_COOLDOWN_MILLISECONDS: number = 60 * 1000;
/** ACC-07: forgot-password answers no sooner than this, so known and unknown emails take similar time. */
export const FORGOT_PASSWORD_MINIMUM_MILLISECONDS: number = 400;

/** ACC-02/ACC-07: identity settings fixed at composition from IdentityConfig and WEB_ORIGIN. */
export interface IdentitySettings {
  readonly enabled: boolean;
  readonly payloadKey: Buffer | null;
  readonly webOrigin: string;
}
export const IDENTITY_SETTINGS: unique symbol = Symbol('IDENTITY_SETTINGS');

interface IssuedToken {
  readonly token: string;
  readonly digest: string;
}

/** ACC-02/ACC-07: 32 random bytes as the emailed token; only its SHA-256 digest is stored. */
function issueToken(): IssuedToken {
  const token: string = randomBytes(32).toString('base64url');
  return { token, digest: digestOf(token) };
}

function digestOf(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

const disabled = (): ApiException => new ApiException(404, 'NOT_FOUND', 'Email identity features are not enabled');
const invalidLink = (): ApiException => new ApiException(404, 'NOT_FOUND', 'This link is invalid, already used or expired');

/**
 * ACC-02/ACC-07: email verification and self-service password recovery, active only when BONUS_IDENTITY_ENABLED is true.
 * Tokens are random, stored as SHA-256 digests, single-use (atomic conditional consumption, one winner), superseded by a
 * newer token of the same purpose and checked against their expiry by the operation itself. Emails are queued in the
 * same transaction through Shared's EmailOutboxWriter with the link sealed (AES-256-GCM) and sent after commit.
 */
@Injectable()
export class IdentityService {
  constructor(
    @InjectModel('User') private readonly users: Model<UserRecord>,
    @InjectModel('AuthSession') private readonly sessions: Model<SessionRecord>,
    @InjectModel('IdentityToken') private readonly tokens: Model<IdentityTokenRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly outbox: EmailOutboxWriter,
    @Inject(IDENTITY_SETTINGS) private readonly settings: IdentitySettings,
  ) {}

  /** ACC-02: whether registration must queue a verification email (and booking must wait for verification). */
  get enabled(): boolean {
    return this.settings.enabled;
  }

  /**
   * ACC-02: issue a verification token for a traveller inside the caller's transaction: older unconsumed verification
   * tokens are superseded, the new token is stored as a digest and its email is queued.
   */
  async issueVerification(userId: Types.ObjectId, now: Date, scope: TransactionScope): Promise<void> {
    if (!this.settings.enabled) throw new Error('Email verification is not enabled');
    await this.issue(userId, 'EmailVerification', VERIFICATION_TOKEN_TTL_MILLISECONDS, now, scope);
  }

  /**
   * ACC-02 (POST /auth/resend-verification): a new verification email for the signed-in, unverified, active traveller,
   * at most once a minute (429 otherwise). The account revision is bumped in the transaction, so concurrent resends
   * serialize and only one passes the cooldown.
   */
  async resendVerification(actor: Actor): Promise<void> {
    if (!this.settings.enabled) throw disabled();
    if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only an active registered traveller verifies an email');
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const user: Pick<UserRecord, '_id' | 'emailVerifiedAt'> | null = await this.users.findOneAndUpdate(
        { _id: actor.id, role: 'RegisteredUser', status: 'Active', mustChangePassword: false },
        { $inc: { revision: 1 } }, { session, returnDocument: 'after', timestamps: false },
      ).select('_id emailVerifiedAt').lean<Pick<UserRecord, '_id' | 'emailVerifiedAt'>>().exec();
      if (user === null) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only an active registered traveller verifies an email');
      if (user.emailVerifiedAt instanceof Date) throw new ApiException(409, 'EMAIL_ALREADY_VERIFIED', 'This email address is already verified');
      const latest: Pick<IdentityTokenRecord, 'createdAt'> | null = await this.latest(user._id, 'EmailVerification', session);
      if (latest !== null && now.getTime() - latest.createdAt.getTime() < VERIFICATION_RESEND_COOLDOWN_MILLISECONDS) {
        const seconds: number = Math.ceil((VERIFICATION_RESEND_COOLDOWN_MILLISECONDS - (now.getTime() - latest.createdAt.getTime())) / 1000);
        throw new ApiException(429, 'RESEND_COOLDOWN', `Wait ${seconds} seconds before asking for another verification email`);
      }
      await this.issue(user._id, 'EmailVerification', VERIFICATION_TOKEN_TTL_MILLISECONDS, now, scope);
    });
  }

  /**
   * ACC-02 (GET /auth/verify-email): consume a current verification token once and mark the email verified. Unknown,
   * used, superseded and expired tokens, and tokens of deactivated accounts, all get the same 404.
   */
  async verifyEmail(token: string): Promise<void> {
    if (!this.settings.enabled) throw disabled();
    if (!identityTokenPattern.test(token)) throw invalidLink();
    const digest: string = digestOf(token);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const consumed: IdentityTokenRecord | null = await this.consume(digest, 'EmailVerification', now, session);
      if (consumed === null) throw invalidLink();
      const user = await this.users.updateOne(
        { _id: consumed.userId, status: { $ne: 'Deactivated' } },
        [{ $set: { emailVerifiedAt: { $ifNull: ['$emailVerifiedAt', now] }, revision: { $add: ['$revision', 1] }, updatedAt: now } }],
        { session, updatePipeline: true, timestamps: false },
      ).exec();
      if (user.matchedCount !== 1) throw invalidLink();
    });
  }

  /**
   * ACC-07 (POST /auth/forgot-password): always the same 202 whether or not the email belongs to an account. Only an
   * Active RegisteredUser gets a reset email (suspended and deactivated accounts never do), at most one a minute; a new
   * token supersedes older ones. The token is generated for every request and the answer waits for a fixed minimum time,
   * so known and unknown emails do similar work.
   */
  async forgotPassword(email: string): Promise<void> {
    if (!this.settings.enabled) throw disabled();
    const started: number = Date.now();
    const normalized: string = email.trim().toLowerCase();
    if (!isEmail(normalized)) throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'email', code: 'isEmail', message: 'email must be an email' }] });
    const issued: IssuedToken = issueToken();
    // The transaction below rechecks Active status under the account guard, so suspended accounts take the same path.
    const user: Pick<UserRecord, '_id'> | null = await this.users.findOne({ emailNormalized: normalized, role: 'RegisteredUser', passwordHash: { $type: 'string' } }).select('_id').lean<Pick<UserRecord, '_id'>>().exec();
    if (user !== null) {
      await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
        const session: ClientSession = transactionSession(this.connection, scope);
        const now: Date = new Date();
        const guarded = await this.users.updateOne({ _id: user._id, role: 'RegisteredUser', status: 'Active', passwordHash: { $type: 'string' } }, { $inc: { revision: 1 } }, { session, timestamps: false }).exec();
        if (guarded.matchedCount !== 1) return;
        const latest: Pick<IdentityTokenRecord, 'createdAt'> | null = await this.latest(user._id, 'PasswordReset', session);
        if (latest !== null && now.getTime() - latest.createdAt.getTime() < RESET_REQUEST_COOLDOWN_MILLISECONDS) return;
        await this.store(user._id, 'PasswordReset', issued, RESET_TOKEN_TTL_MILLISECONDS, now, scope);
      });
    }
    const remaining: number = FORGOT_PASSWORD_MINIMUM_MILLISECONDS - (Date.now() - started);
    if (remaining > 0) await delay(remaining);
  }

  /**
   * ACC-07 (POST /auth/reset-password): in one transaction consume the current reset token, replace the password, clear
   * the temporary-password flag and lock counters, and revoke every session. Only an Active RegisteredUser can reset
   * (409 otherwise, and the token stays unused); an invalid, used, superseded or expired token is 404. Of concurrent
   * redemptions exactly one wins.
   */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    if (!this.settings.enabled) throw disabled();
    if (!identityTokenPattern.test(token)) throw invalidLink();
    if (newPassword.length < 8 || newPassword.length > 128 || !/^(?=.*[A-Za-z])(?=.*\d)[\s\S]+$/.test(newPassword)) {
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'newPassword', code: 'password', message: 'newPassword must be 8 to 128 characters with a letter and a digit' }] });
    }
    const digest: string = digestOf(token);
    const passwordHash: string = await hashPassword(newPassword);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const consumed: IdentityTokenRecord | null = await this.consume(digest, 'PasswordReset', now, session);
      if (consumed === null) throw invalidLink();
      const user = await this.users.updateOne(
        { _id: consumed.userId, role: 'RegisteredUser', status: 'Active', passwordHash: { $type: 'string' } },
        { $set: { passwordHash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null }, $inc: { revision: 1 } },
        { session },
      ).exec();
      if (user.matchedCount !== 1) throw new ApiException(409, 'ACCOUNT_NOT_ELIGIBLE', 'This account cannot reset its password');
      await this.sessions.updateMany({ userId: consumed.userId, revokedAt: null }, { $set: { revokedAt: now }, $inc: { revision: 1 } }, { session }).exec();
    });
  }

  /**
   * GEN-01-B (ACC-13): queue the moderator invitation inside the account-creation transaction. It names the role and
   * links to sign-in; it never contains the temporary password, which the administrator transmits separately.
   */
  async inviteModerator(userId: Types.ObjectId, role: 'AirlineModerator' | 'HotelModerator', now: Date, scope: TransactionScope): Promise<void> {
    if (!this.settings.enabled) throw new Error('Moderator invitations require the identity bonus');
    await this.outbox.enqueue({
      deliveryKey: `ModeratorInvitation:${userId.toHexString()}`, recipientId: userId.toHexString(), template: 'ModeratorInvitation',
      payload: openEmailPayloadRecord({ roleLabel: role === 'AirlineModerator' ? 'airline moderator' : 'hotel moderator', signInUrl: `${this.settings.webOrigin}/login` }),
      payloadExpiresAt: null, now,
    }, scope);
  }

  private latest(userId: Types.ObjectId, purpose: IdentityTokenPurpose, session: ClientSession): Promise<Pick<IdentityTokenRecord, 'createdAt'> | null> {
    return this.tokens.findOne({ userId, purpose }).sort({ createdAt: -1, _id: -1 }).select('createdAt').session(session).lean<Pick<IdentityTokenRecord, 'createdAt'>>().exec();
  }

  private consume(digest: string, purpose: IdentityTokenPurpose, now: Date, session: ClientSession): Promise<IdentityTokenRecord | null> {
    return this.tokens.findOneAndUpdate(
      { digest, purpose, consumedAt: null, supersededAt: null, expiresAt: { $gt: now } },
      { $set: { consumedAt: now } }, { session, returnDocument: 'after' },
    ).lean<IdentityTokenRecord>().exec();
  }

  private async issue(userId: Types.ObjectId, purpose: IdentityTokenPurpose, ttl: number, now: Date, scope: TransactionScope): Promise<void> {
    await this.store(userId, purpose, issueToken(), ttl, now, scope);
  }

  /** ACC-02/ACC-07: supersede older usable tokens, store the digest and queue the sealed link, all in one transaction. */
  private async store(userId: Types.ObjectId, purpose: IdentityTokenPurpose, issued: IssuedToken, ttl: number, now: Date, scope: TransactionScope): Promise<void> {
    if (this.settings.payloadKey === null) throw new Error('Email identity requires EMAIL_PAYLOAD_KEY');
    const session: ClientSession = transactionSession(this.connection, scope);
    await this.tokens.updateMany({ userId, purpose, consumedAt: null, supersededAt: null }, { $set: { supersededAt: now } }, { session }).exec();
    const expiresAt: Date = new Date(now.getTime() + ttl);
    const tokenId: Types.ObjectId = new Types.ObjectId();
    await this.tokens.create([{ _id: tokenId, userId, purpose, digest: issued.digest, expiresAt, consumedAt: null, supersededAt: null, createdAt: now }], { session, timestamps: false });
    const path: string = purpose === 'EmailVerification' ? 'verify-email' : 'reset-password';
    const link: string = `${this.settings.webOrigin}/${path}?token=${issued.token}`;
    await this.outbox.enqueue({
      deliveryKey: `${purpose}:${tokenId.toHexString()}`, recipientId: userId.toHexString(), template: purpose,
      payload: sealEmailPayload(this.settings.payloadKey, { link }), payloadExpiresAt: expiresAt, now,
    }, scope);
  }
}
