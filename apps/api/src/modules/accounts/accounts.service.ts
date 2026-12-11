import { PLATFORM_CURRENCY } from '../../platform/money';
import {
  OAuthCompletionService,
  type OAuthFinalizationInput,
} from './external-auth/oauth-completion.service';
import type { ExternalIdentityRecord } from './persistence/external-identity.schema';
import { registrationConsentAt } from './registration-consent';
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { plainToInstance } from 'class-transformer';
import { isEmail, validateSync } from 'class-validator';
import { randomBytes } from 'node:crypto';
import { Connection, Model, QueryFilter, Types, mongo } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { AccountEligibility, AccountReadOperations, PublicAuthorProfile, PublicAuthorSummary, publicAuthorSummary } from './contracts';
import { ApiException } from '../../platform/http';
import { AccountStatus, Actor } from './actor';
import { AccountListItemDto, AccountListQueryDto, AccountPageDto, AccountProfileDto, ChangePasswordDto, ModeratorCreateDto, ProfileUpdateDto, RegisterDto, TemporaryPasswordDto, UserProfileDto } from './accounts.dto';
import { AccountRequestRecord } from './persistence/account-request.schema';
import { AccountAuditWriter } from '../shared/account-audit.writer';
import { AirlineAssignmentService } from '../flights/airline-assignment.service';
import { HotelAssignmentService } from '../hotels/hotel-assignment.service';
import { AuditReader } from '../shared/audit.reader';
import { AuditService } from '../shared/audit.service';
import { NotificationService } from '../shared/notification.service';
import { AuditPageDto, AuditQueryDto } from '../shared/audit.dto';
import { ReferenceService } from '../reference/reference.service';
import { IssuedCredentials } from './cookies';
import { hashCredential, hashPassword, verifyPassword } from './passwords';
import { UserRecord } from './persistence/user.schema';
import { SessionRecord } from './persistence/session.schema';
import { ModeratorStatusAction, reactivateModerator, suspendModerator } from './moderator-lifecycle';
import { IdentityService } from './identity.service';
import type { EmailRecipient, EmailRecipientDirectory } from '../shared/email-transport';
type AccountEligibilityRecord = Pick<UserRecord, '_id' | 'role' | 'status' | 'eligibilityEpoch' | 'mustChangePassword'> & { readonly emailVerifiedAt?: Date | null };
const eligibilityFields: string = '_id role status eligibilityEpoch mustChangePassword emailVerifiedAt';
type PublicAuthorRecord = Pick<UserRecord, '_id' | 'name' | 'status'>;
/** ACC-02: with the identity bonus enabled a traveller is email-verified only after verification; otherwise always. */
function eligibilityOf(user: AccountEligibilityRecord, verificationRequired: boolean): AccountEligibility {
  const emailVerified: boolean = !verificationRequired || user.role !== 'RegisteredUser' || user.emailVerifiedAt instanceof Date;
  return { accountId: user._id.toHexString(), role: user.role, status: user.status, eligibilityEpoch: user.eligibilityEpoch, mustChangePassword: user.mustChangePassword, emailVerified };
}
export interface TravellerStatusChange {
  readonly profile: UserProfileDto;
  readonly eligibilityEpoch: number;
  readonly revision: number;
  readonly changed: boolean;
}

interface AccessClaims { sub: string; sid: string }
export interface SessionResult { actor: Actor; credentials: IssuedCredentials }
const IDLE_MS: number = 30 * 60 * 1000;
function actorOf(user: UserRecord): Actor {
  return { id: user._id.toHexString(), name: user.name, role: user.role, status: user.status, preferredCurrency: user.preferredCurrency,
    moderatorAssignment: user.moderatorAssignment ? { kind: user.moderatorAssignment.kind, providerId: user.moderatorAssignment.providerId.toHexString() } : null, mustChangePassword: user.mustChangePassword };
}
function profileOf(user: UserRecord): AccountProfileDto {
  return { id: user._id.toHexString(), name: user.name, email: user.email, phone: user.phone, preferredCurrency: user.preferredCurrency, role: user.role, status: user.status, registeredAt: user.createdAt };
}
function requireActive(user: UserRecord | null): UserRecord {
  if (user?.status === 'Suspended') throw new ApiException(403, 'ACCOUNT_SUSPENDED', 'Account suspended');
  if (!user || user.status !== 'Active') throw new ApiException(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  return user;
}
function refreshIdentity(token: string): Types.ObjectId {
  const [id, secret, extra] = token.split('.');
  if (!id || !Types.ObjectId.isValid(id) || !secret || secret.length !== 43 || extra !== undefined) throw new ApiException(401, 'INVALID_SESSION', 'A valid refresh session is required');
  return new Types.ObjectId(id);
}
export interface AuthenticationMethods {
  readonly hasPassword: boolean;
  readonly connectedProviders: readonly 'google'[];
}

@Injectable()
export class AccountsService implements AccountReadOperations, EmailRecipientDirectory {
  constructor(
    private readonly oauthCompletions: OAuthCompletionService,
    @InjectModel('ExternalIdentity')
    private readonly externalIdentities: Model<ExternalIdentityRecord>,@InjectModel('User') private readonly users: Model<UserRecord>, @InjectModel('AuthSession') private readonly sessions: Model<SessionRecord>, @InjectModel('AccountRequestKey') private readonly requests: Model<AccountRequestRecord>, @InjectConnection() private readonly connection: Connection, private readonly jwt: JwtService, private readonly audit: AccountAuditWriter, private readonly airlines: AirlineAssignmentService, private readonly hotels: HotelAssignmentService, private readonly reference: ReferenceService, private readonly auditReader: AuditReader, private readonly statusAudit: AuditService, private readonly notifications: NotificationService, private readonly identity: IdentityService) {}

  /** ACC-15: revoke the moderator's sessions and record the change without modifying the provider. */
  async suspendModerator(input: ModeratorStatusAction): Promise<UserProfileDto> {
    const moderator: UserRecord = await suspendModerator({
      connection: this.connection,
      users: this.users,
      sessions: this.sessions,
      audit: this.statusAudit,
      notifications: this.notifications,
    }, input);
    return profileOf(moderator);
  }

  /** ACC-15: restore the moderator's access through a new login. */
  async reactivateModerator(input: ModeratorStatusAction): Promise<UserProfileDto> {
    const moderator: UserRecord = await reactivateModerator({
      connection: this.connection,
      users: this.users,
      sessions: this.sessions,
      audit: this.statusAudit,
      notifications: this.notifications,
    }, input);
    return profileOf(moderator);
  }

  /** ACC-11/17: application-level admin operations recheck the current persisted role and access. */
  async requireAdministrator(actorId: string, scope: TransactionScope): Promise<void> {
    if (!Types.ObjectId.isValid(actorId)) throw new BadRequestException('Invalid administrator identity');
    const admin = await this.users.exists({ _id: actorId, role: 'Administrator', status: 'Active', mustChangePassword: false })
      .session(transactionSession(this.connection, scope)).exec();
    if (!admin) throw new ApiException(403, 'ROLE_FORBIDDEN', 'An active administrator is required');
  }

  /** ACC-15/16: serialize administrative changes with any eligibility change to the actor. */
  async guardAdministrator(actorId: string, scope: TransactionScope): Promise<void> {
    if (!Types.ObjectId.isValid(actorId)) throw new BadRequestException('Invalid administrator identity');
    const result = await this.users.updateOne(
      { _id: actorId, role: 'Administrator', status: 'Active', mustChangePassword: false },
      { $inc: { revision: 1 } }, { session: transactionSession(this.connection, scope), timestamps: false },
    ).exec();
    if (result.matchedCount !== 1) throw new ApiException(403, 'ROLE_FORBIDDEN', 'An active administrator is required');
  }

  /** ACC-12/16: commit the eligibility fence before any cross-domain checks in the same transaction. */
  async changeTravellerStatus(accountId: string, status: AccountStatus, now: Date, scope: TransactionScope): Promise<TravellerStatusChange> {
    if (!Types.ObjectId.isValid(accountId)) throw new BadRequestException('Invalid traveller identity');
    const session = transactionSession(this.connection, scope);
    const current: UserRecord | null = await this.users.findOne({ _id: accountId, role: 'RegisteredUser' })
      .session(session).lean<UserRecord>().exec();
    if (!current) throw new ApiException(404, 'ACCOUNT_NOT_FOUND', 'Traveller account not found');
    if (current.status === 'Deactivated' || (status === 'Deactivated' && (current.status !== 'Active' || current.mustChangePassword))) {
      throw new ApiException(409, 'STATE_CONFLICT', 'Account status cannot be changed from its current state');
    }
    if (current.status === status) return { profile: profileOf(current), eligibilityEpoch: current.eligibilityEpoch, revision: current.revision, changed: false };
    const updated: UserRecord | null = await this.users.findOneAndUpdate(
      { _id: current._id, revision: current.revision, status: current.status, role: 'RegisteredUser' },
      { $set: { status, eligibilityChangedAt: now }, $inc: { revision: 1, eligibilityEpoch: 1 } },
      { session, returnDocument: 'after', runValidators: true },
    ).lean<UserRecord>().exec();
    if (!updated) throw new ApiException(409, 'STATE_CONFLICT', 'Account changed during the status transition');
    if (status !== 'Active') {
      await this.sessions.updateMany({ userId: updated._id, revokedAt: null },
        { $set: { revokedAt: now }, $inc: { revision: 1 } }, { session }).exec();
    }
    return { profile: profileOf(updated), eligibilityEpoch: updated.eligibilityEpoch, revision: updated.revision, changed: true };
  }

  /** ACC-15: affected moderator recipients remain in the accounts boundary. */
  async listProviderModerators(kind: 'Hotel' | 'Airline', providerId: string, scope: TransactionScope): Promise<readonly string[]> {
    const moderators: Pick<UserRecord, '_id'>[] = await this.users.find({
      role: kind === 'Hotel' ? 'HotelModerator' : 'AirlineModerator', status: { $ne: 'Deactivated' },
      'moderatorAssignment.kind': kind, 'moderatorAssignment.providerId': providerId,
    }).session(transactionSession(this.connection, scope)).select('_id').lean<Pick<UserRecord, '_id'>[]>().exec();
    return moderators.map((moderator: Pick<UserRecord, '_id'>): string => moderator._id.toHexString());
  }

  /** GEN-07: recheck the administrator before reading sanitized audit records. */
  async listAudit(actorId: string, query: AuditQueryDto): Promise<AuditPageDto> {
    if (!Types.ObjectId.isValid(actorId)) throw new BadRequestException('Invalid administrator identity');
    const actor = await this.users.findOne({ _id: actorId, role: 'Administrator', status: 'Active', mustChangePassword: false }).select('_id').exec();
    if (!actor) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Audit reads require an active administrator');
    return this.auditReader.list(actorId, query);
  }

  /** ACC-13: create an audited moderator only for an existing provider of the matching type. */
  async createModerator(actorId: string, input: ModeratorCreateDto, requestKey: string, correlationId: string): Promise<AccountProfileDto> {
    const candidate: ModeratorCreateDto = plainToInstance(ModeratorCreateDto, input);
    if (!Types.ObjectId.isValid(actorId) || !/^[\x21-\x7e]{1,128}$/.test(requestKey) || validateSync(candidate, { whitelist: true, forbidNonWhitelisted: true }).length) throw new BadRequestException('Invalid moderator fields or Idempotency-Key');
    const name: string = candidate.name.trim(); const email: string = candidate.email.trim(); const providerId: string = new Types.ObjectId(candidate.providerId).toHexString();
    const fingerprint: string = hashCredential(JSON.stringify(['CreateModerator', name, email, candidate.role, providerId]));
    const passwordHash: string = await hashPassword(candidate.temporaryPassword);
    const identity = { actorId: new Types.ObjectId(actorId), operation: 'CreateModerator' as const, requestKey };
    try {
      return await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<AccountProfileDto> => {
        const session = transactionSession(this.connection, scope);
        const admin = await this.users.updateOne({ _id: actorId, role: 'Administrator', status: 'Active', mustChangePassword: false }, { $inc: { revision: 1 } }, { session, timestamps: false }).exec();
        if (admin.matchedCount !== 1) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Moderator creation requires an active administrator');
        const previous = await this.requests.findOne(identity).select('+passwordVerifier').session(session).lean<AccountRequestRecord>().exec();
        if (previous) {
          if (previous.fingerprint !== fingerprint || !await verifyPassword(candidate.temporaryPassword, previous.passwordVerifier)) throw new ApiException(409, 'STATE_CONFLICT', 'Idempotency-Key was used for a different request');
          return previous.response;
        }
        if (candidate.role === 'AirlineModerator') await this.airlines.guardAssignment(providerId, scope);
        else await this.hotels.guardAssignment(providerId, scope);
        const now: Date = new Date();
        const user = new this.users({ eligibilityEpoch: 0, eligibilityChangedAt: now, name, email, emailNormalized: email.toLowerCase(), passwordHash, phone: null, preferredCurrency: PLATFORM_CURRENCY, role: candidate.role, status: 'Active', moderatorAssignment: { kind: candidate.role === 'AirlineModerator' ? 'Airline' : 'Hotel', providerId: new Types.ObjectId(providerId) }, registrationConsent: null, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null, revision: 0, createdAt: now, updatedAt: now });
        await user.validate();
        await this.users.collection.insertOne(user.toObject(), { session });
        await this.audit.append({ actorId, targetId: user._id.toHexString(), action: 'AccountCreated', occurredAt: now, correlationId }, scope);
        // GEN-01-B: the invitation never carries the temporary password; the administrator sends it separately.
        if (this.identity.enabled) await this.identity.inviteModerator(user._id, candidate.role, now, scope);
        const response: AccountProfileDto = profileOf(user);
        const request = new this.requests({ ...identity, fingerprint, passwordVerifier: passwordHash, response, createdAt: now, updatedAt: now });
        await request.validate();
        await this.requests.collection.insertOne(request.toObject(), { session });
        return response;
      });
    } catch (error: unknown) {
      if (error instanceof mongo.MongoServerError && error.code === 11000) throw new ApiException(409, 'STATE_CONFLICT', 'Account email or Idempotency-Key conflicts with an existing request');
      throw error;
    }
  }

  /** ACC-07a: reset a non-administrator credential, revoke sessions and audit atomically with replay protection. */
  async resetPassword(actorId: string, targetId: string, input: TemporaryPasswordDto, requestKey: string, correlationId: string): Promise<AccountProfileDto> {
    const candidate: TemporaryPasswordDto = plainToInstance(TemporaryPasswordDto, input);
    if (!Types.ObjectId.isValid(actorId) || !Types.ObjectId.isValid(targetId) || !/^[\x21-\x7e]{1,128}$/.test(requestKey) || validateSync(candidate, { whitelist: true, forbidNonWhitelisted: true }).length) throw new BadRequestException('Invalid reset identity, password or Idempotency-Key');
    const fingerprint: string = hashCredential(JSON.stringify(['ResetPassword', targetId.toLowerCase()]));
    const passwordHash: string = await hashPassword(candidate.temporaryPassword);
    const identity = { actorId: new Types.ObjectId(actorId), operation: 'ResetPassword' as const, requestKey };
    try {
      return await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<AccountProfileDto> => {
        const session = transactionSession(this.connection, scope);
        const admin = await this.users.updateOne({ _id: actorId, role: 'Administrator', status: 'Active', mustChangePassword: false }, { $inc: { revision: 1 } }, { session, timestamps: false }).exec();
        if (admin.matchedCount !== 1) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Password reset requires an active administrator');
        const previous = await this.requests.findOne(identity).select('+passwordVerifier').session(session).lean<AccountRequestRecord>().exec();
        if (previous) {
          if (previous.fingerprint !== fingerprint || !await verifyPassword(candidate.temporaryPassword, previous.passwordVerifier)) throw new ApiException(409, 'STATE_CONFLICT', 'Idempotency-Key was used for a different request');
          return previous.response;
        }
        const user = await this.users.findOneAndUpdate({ _id: targetId, role: { $in: ['RegisteredUser', 'AirlineModerator', 'HotelModerator'] } }, { $set: { passwordHash, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null }, $inc: { revision: 1 } }, { session, returnDocument: 'after' }).exec();
        if (!user) throw new ApiException(404, 'ACCOUNT_NOT_FOUND', 'User or moderator account not found');
        const now: Date = new Date();
        await this.sessions.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: now }, $inc: { revision: 1 } }, { session }).exec();
        await this.audit.append({ actorId, targetId, action: 'TemporaryPasswordIssued', occurredAt: now, correlationId }, scope);
        const response: AccountProfileDto = profileOf(user);
        const request = new this.requests({ ...identity, fingerprint, passwordVerifier: passwordHash, response, createdAt: now, updatedAt: now });
        await request.validate();
        await this.requests.collection.insertOne(request.toObject(), { session });
        return response;
      });
    } catch (error: unknown) {
      if (error instanceof mongo.MongoServerError && error.code === 11000) throw new ApiException(409, 'STATE_CONFLICT', 'Concurrent reset is in progress; retry with the same Idempotency-Key');
      throw error;
    }
  }

  /** Revoke a browser-bound Google authentication and its correlated session. */
  async invalidateGoogleAuthentication(
    browserBinding: string,
  ): Promise<void> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(browserBinding)) {
      return;
    }

    const bindingDigest = hashCredential(browserBinding);

    await runDatabaseTransaction(
      this.connection,
      async (scope: TransactionScope): Promise<void> => {
        const session = transactionSession(
          this.connection,
          scope,
        );

        await this.oauthCompletions.invalidate(
          browserBinding,
          scope,
        );

        await this.sessions.updateOne({
          oauthBindingDigest: bindingDigest,
          revokedAt: null,
        }, {
          $set: { revokedAt: new Date() },
          $inc: { revision: 1 },
        }, { session }).exec();
      },
    );
  }

  /** Return authentication capabilities, never credential material. */
  async readAuthenticationMethods(
    accountId: string,
  ): Promise<AuthenticationMethods> {
    if (!Types.ObjectId.isValid(accountId)) {
      throw new BadRequestException('Invalid account identity');
    }

    const user = requireActive(
      await this.users.findById(accountId)
        .select('+passwordHash')
        .exec(),
    );

    const hasPassword =
      typeof user.passwordHash === 'string' &&
      user.passwordHash.length > 0;

    if (!hasPassword && user.passwordHash !== null) {
      throw new Error('Invalid persisted authentication configuration');
    }

    if (user.mustChangePassword && !hasPassword) {
      throw new Error('Mandatory password replacement requires a password');
    }

    const googleConnected = await this.externalIdentities.exists({
      userId: user._id,
      provider: 'google',
    }).exec();

    return {
      hasPassword,
      connectedProviders: googleConnected ? ['google'] : [],
    };
  }

  /** ACC-09: return only the authenticated account's safe profile. */
  async readProfile(accountId: string): Promise<UserProfileDto> {
    if (!Types.ObjectId.isValid(accountId)) throw new BadRequestException('Invalid account identity');
    const user = requireActive(await this.users.findById(accountId).exec());
    if (user.mustChangePassword) throw new ApiException(403, 'PASSWORD_CHANGE_REQUIRED', 'Change the temporary password before using this operation');
    return profileOf(user);
  }

  /** ACC-09: validate the complete profile before saving any field. */
  async updateProfile(accountId: string, input: ProfileUpdateDto): Promise<UserProfileDto> {
    const candidate: ProfileUpdateDto = plainToInstance(ProfileUpdateDto, input);
    if (!Types.ObjectId.isValid(accountId) || validateSync(candidate, { whitelist: true, forbidNonWhitelisted: true }).length) throw new BadRequestException('Profile fields are invalid');
    try { await this.reference.supportedCurrencyFacts(candidate.preferredCurrency, null); }
    catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 404) throw new BadRequestException('Preferred currency is not supported');
      throw error;
    }
    const user = await this.users.findOneAndUpdate({ _id: accountId, status: 'Active', mustChangePassword: false }, { $set: { name: candidate.name.trim(), phone: candidate.phone, preferredCurrency: candidate.preferredCurrency }, $inc: { revision: 1 } }, { returnDocument: 'after', runValidators: true }).exec();
    if (!user) throw new ApiException(409, 'ACCOUNT_CHANGED', 'Account is no longer eligible for a profile update');
    return profileOf(user);
  }

  /** ACC-14: authorize and filter accounts before calculating the page and total. */
  async listAccounts(actorId: string, input: AccountListQueryDto): Promise<AccountPageDto> {
    const candidate: AccountListQueryDto = plainToInstance(AccountListQueryDto, input);
    if (!Types.ObjectId.isValid(actorId) || validateSync(candidate, { whitelist: true, forbidNonWhitelisted: true }).length) throw new BadRequestException('Account list query is invalid');
    const actor = await this.users.findOne({ _id: actorId, role: 'Administrator', status: 'Active', mustChangePassword: false }).select('_id').exec();
    if (!actor) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Account listing requires an active administrator');
    const filter: QueryFilter<UserRecord> = {};
    if (candidate.role !== undefined) filter.role = candidate.role;
    if (candidate.status !== undefined) filter.status = candidate.status;
    if (candidate.keyword !== undefined && candidate.keyword.trim() !== '') {
      const literal: string = candidate.keyword.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [{ name: { $regex: literal, $options: 'i' } }, { emailNormalized: { $regex: literal, $options: 'i' } }];
    }
    const page: number = candidate.page ?? 1;
    const total: number = await this.users.countDocuments(filter).exec();
    const records: UserRecord[] = page > Math.ceil(total / 10) ? [] : await this.users.find(filter).select('_id name email phone preferredCurrency role status createdAt').sort({ createdAt: -1, _id: -1 }).skip((page - 1) * 10).limit(10).lean<UserRecord[]>().exec();
    const items: AccountListItemDto[] = records.map((user: UserRecord): AccountListItemDto => ({ id: user._id.toHexString(), name: user.name, email: user.email, phone: user.phone, preferredCurrency: user.preferredCurrency, role: user.role, status: user.status, registeredAt: user.createdAt }));
    return { items, page, pageSize: 10, total };
  }

  /** ACC-01/GEN-13: owning registration operation ignores no privilege fields and never accepts roles. */
  async register(input: RegisterDto): Promise<Actor> {
    const candidate: RegisterDto = plainToInstance(RegisterDto, input);
    const errors = validateSync(candidate, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length) throw new BadRequestException('Registration violates the required fields or password/consent rules');
    const now: Date = new Date();
    const fields = { eligibilityEpoch: 0, eligibilityChangedAt: now, name: candidate.name.trim(), email: candidate.email.trim(), emailNormalized: candidate.email.trim().toLowerCase(), passwordHash: await hashPassword(candidate.password), phone: null,
      preferredCurrency: PLATFORM_CURRENCY, role: 'RegisteredUser' as const, status: 'Active' as const, moderatorAssignment: null,
      registrationConsent: registrationConsentAt(now), mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, emailVerifiedAt: null, revision: 0 };
    if (!this.identity.enabled) return actorOf(await this.users.create(fields));
    // ACC-02: with the bonus enabled the account and its verification email commit together.
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Actor> => {
      const [user] = await this.users.create([fields], { session: transactionSession(this.connection, scope) });
      if (user === undefined) throw new Error('Registration did not create the account');
      await this.identity.issueVerification(user._id, now, scope);
      return actorOf(user);
    });
  }

  /** ACC-04/05: atomic failure increments cannot be lost under concurrent attempts. */
  async login(email: string, password: string): Promise<SessionResult> {
    if (!isEmail(email.trim()) || password.length < 1 || password.length > 128) throw new BadRequestException('Email/password input is invalid');
    const now: Date = new Date();
    const found = await this.users.findOne({ emailNormalized: email.trim().toLowerCase() }).select('+passwordHash').exec();
    const passwordHash = found?.passwordHash;
    if (!found || typeof passwordHash !== 'string') { await hashPassword(password); throw new ApiException(401, 'INVALID_CREDENTIALS', 'Invalid email or password'); }
    const user = found;
    if (user.status === 'Active' && user.lockedUntil && user.lockedUntil > now) throw new ApiException(423, 'ACCOUNT_LOCKED', 'Account locked for 15 minutes');
    if (!await verifyPassword(password, passwordHash)) {
      if (user.status !== 'Active') throw new ApiException(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      const count = { $add: [{ $cond: [{ $and: [{ $ne: ['$lockedUntil', null] }, { $lte: ['$lockedUntil', now] }] }, 0, '$failedLoginCount'] }, 1] };
      const updated = await this.users.findOneAndUpdate({ _id: user._id, status: 'Active', $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] }, [{ $set: { failedLoginCount: count, lockedUntil: { $cond: [{ $gte: [count, 5] }, new Date(now.getTime() + 15 * 60 * 1000), null] }, revision: { $add: ['$revision', 1] } } }], { returnDocument: 'after', updatePipeline: true }).exec();
      if (!updated) {
        const current: Pick<UserRecord, 'status' | 'lockedUntil'> | null = await this.users.findById(user._id).select('status lockedUntil').lean<Pick<UserRecord, 'status' | 'lockedUntil'>>().exec();
        if (current?.status === 'Active' && current.lockedUntil && current.lockedUntil > now) throw new ApiException(423, 'ACCOUNT_LOCKED', 'Account locked for 15 minutes');
        throw new ApiException(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }
      if (updated.failedLoginCount >= 5) throw new ApiException(423, 'ACCOUNT_LOCKED', 'Account locked for 15 minutes');
      throw new ApiException(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }
    return this.issueSession(user, now);
  }

  /**
   * Issue application credentials only after the owning authentication
   * operation has established the account's identity.
   */
  private async issueSession(
    user: UserRecord,
    now: Date,
    google?: {
      readonly scope: TransactionScope;
      readonly bindingDigest: string;
    },
  ): Promise<SessionResult> {
    requireActive(user);

    if (user.lockedUntil && user.lockedUntil > now) {
      throw new ApiException(
        423,
        'ACCOUNT_LOCKED',
        'Account locked for 15 minutes',
      );
    }

    const sid = new Types.ObjectId();
    const refresh: string = `${sid.toHexString()}.${randomBytes(32).toString('base64url')}`;
    if (google && !/^[a-f0-9]{64}$/.test(google.bindingDigest)) {
      throw new Error('Invalid Google session correlation digest');
    }

    const persist = async (
      session: import('mongoose').ClientSession,
    ): Promise<void> => {
      const guard = await this.users.updateOne({ _id: user._id, revision: user.revision, status: 'Active' }, { $set: { failedLoginCount: 0, lockedUntil: null }, $inc: { revision: 1 } }, { session }).exec();
      if (guard.modifiedCount !== 1) throw new ApiException(409, 'ACCOUNT_CHANGED', 'Account changed during sign-in; retry');
      await this.sessions.create([{
        _id: sid,
        userId: user._id,
        refreshTokenHash: hashCredential(refresh),
        lastAuthenticatedAt: now,
        expiresAt: new Date(now.getTime() + IDLE_MS),
        revokedAt: null,
        revision: 0,
        ...(google
          ? { oauthBindingDigest: google.bindingDigest }
          : {}),
      }], { session });
    };

    if (google) {
      await persist(
        transactionSession(this.connection, google.scope),
      );
    } else {
      await this.connection.transaction(persist);
    }
    return { actor: actorOf(user), credentials: { access: await this.signAccess(user._id, sid), refresh } };
  }

  /**
   * Complete a browser-bound Google authentication transaction.
   * Provider identity is established internally, never supplied
   * directly by an HTTP client.
   */
  async finalizeGoogleSignIn(
    input: OAuthFinalizationInput,
  ): Promise<SessionResult & { returnTo: string | null }> {
    return runDatabaseTransaction(
      this.connection,
      async (scope: TransactionScope): Promise<
        SessionResult & { returnTo: string | null }
      > => {
        const session = transactionSession(
          this.connection,
          scope,
        );

        const completed = await this.oauthCompletions.consume(
          input,
          scope,
        );

        const { identity, registrationConsent } = completed;

        if (
          typeof input.browserBinding !== 'string' ||
          !/^[A-Za-z0-9_-]{43}$/.test(input.browserBinding)
        ) {
          throw new ApiException(
            400,
            'GOOGLE_COMPLETION_INVALID',
            'Google authentication expired or was superseded; please try again',
          );
        }

        const google = {
          scope,
          bindingDigest: hashCredential(input.browserBinding),
        };

        const now = new Date();

        const linked = await this.externalIdentities.findOne({
          provider: identity.provider,
          providerSubject: identity.providerSubject,
        }).session(session).exec();

        if (linked) {
          const user = await this.users.findById(
            linked.userId,
          ).session(session).exec();

          if (
            !user ||
            user.role !== 'RegisteredUser' ||
            user.mustChangePassword
          ) {
            throw new ApiException(
              403,
              'GOOGLE_ACCOUNT_NOT_ELIGIBLE',
              'This account cannot use Google sign-in',
            );
          }

          return {
            ...await this.issueSession(user, now, google),
            returnTo: completed.returnTo ?? null,
          };
        }

        // Unknown identities require explicit registration consent.
        if (!registrationConsent) {
          throw new ApiException(
            409,
            'GOOGLE_REGISTRATION_REQUIRED',
            'Registration is required before Google sign-in',
          );
        }

        const currentConsent = registrationConsentAt(
          registrationConsent.acceptedAt,
        );

        if (
          registrationConsent.termsVersion !== currentConsent.termsVersion ||
          registrationConsent.privacyVersion !== currentConsent.privacyVersion
        ) {
          throw new ApiException(
            409,
            'REGISTRATION_CONSENT_INVALID',
            'Please accept the current registration policies',
          );
        }

        const email = identity.email;

        if (
          !email ||
          !isEmail(email) ||
          !identity.emailVerified ||
          !identity.authoritativeEmail
        ) {
          throw new ApiException(
            403,
            'GOOGLE_EMAIL_NOT_ELIGIBLE',
            'Google registration requires an eligible verified email',
          );
        }

        const emailNormalized = email.trim().toLowerCase();

        const existing = await this.users.exists({
          emailNormalized,
        }).session(session).exec();

        if (existing) {
          throw new ApiException(
            409,
            'GOOGLE_ACCOUNT_LINK_REQUIRED',
            'Use your existing sign-in method to access this account',
          );
        }

        const [created] = await this.users.create([{
          name: identity.name || 'Traveller',
          email: email.trim(),
          emailNormalized,
          passwordHash: null,
          phone: null,
          preferredCurrency: PLATFORM_CURRENCY,
          role: 'RegisteredUser',
          status: 'Active',
          moderatorAssignment: null,
          registrationConsent,
          mustChangePassword: false,
          failedLoginCount: 0,
          lockedUntil: null,
          emailVerifiedAt: now,
          eligibilityEpoch: 0,
          eligibilityChangedAt: now,
          revision: 0,
        }], { session });

        if (!created) {
          throw new Error(
            'Google registration did not create an account',
          );
        }

        await this.externalIdentities.create([{
          provider: identity.provider,
          providerSubject: identity.providerSubject,
          userId: created._id,
        }], { session });

        return {
          ...await this.issueSession(created, now, google),
          returnTo: completed.returnTo ?? null,
        };
      },
    ).catch((error: unknown) => {
      if (
        error instanceof mongo.MongoServerError &&
        error.code === 11000
      ) {
        const pattern: unknown = error.keyPattern;

        if (typeof pattern === 'object' && pattern !== null) {
          const keys = Object.keys(pattern).sort().join(',');

          if (keys === 'emailNormalized') {
            throw new ApiException(
              409,
              'GOOGLE_ACCOUNT_LINK_REQUIRED',
              'Use your existing sign-in method to access this account',
            );
          }

          if (keys === 'provider,providerSubject') {
            throw new ApiException(
              409,
              'ACCOUNT_CHANGED',
              'Account changed during sign-in; retry',
            );
          }
        }
      }

      throw error;
    });
  }

  /** ACC-19: signed access still checks current account/session and slides only a live session. */
  async authenticate(access: string): Promise<Actor> {
    if (!access) throw new ApiException(401, 'AUTH_REQUIRED', 'Sign in to continue');
    let claims: AccessClaims;
    try { claims = await this.jwt.verifyAsync<AccessClaims>(access); }
    catch (error: unknown) {
      if (error instanceof Error && error.name === 'TokenExpiredError') throw new ApiException(401, 'ACCESS_EXPIRED', 'Access credential expired');
      if (error instanceof Error && ['JsonWebTokenError', 'NotBeforeError'].includes(error.name)) throw new ApiException(401, 'INVALID_SESSION', 'Session is invalid');
      throw error;
    }
    if (!Types.ObjectId.isValid(claims.sid) || !Types.ObjectId.isValid(claims.sub)) throw new ApiException(401, 'INVALID_SESSION', 'Session is invalid');
    const now: Date = new Date();
    const session = await this.sessions.findOne({ _id: claims.sid, userId: claims.sub, revokedAt: null, expiresAt: { $gt: now } }).exec();
    if (!session) throw new ApiException(401, 'SESSION_EXPIRED', 'Session expired; sign in again');
    const user = requireActive(await this.users.findById(session.userId).exec());
    const touched = await this.sessions.updateOne({ _id: session._id, revokedAt: null, expiresAt: { $gt: now } }, { $max: { lastAuthenticatedAt: now, expiresAt: new Date(now.getTime() + IDLE_MS) } }).exec();
    if (touched.matchedCount !== 1) throw new ApiException(401, 'SESSION_EXPIRED', 'Session expired; sign in again');
    return actorOf(user);
  }

  /** ACC-06/19: a stale concurrent refresh cannot rotate or revoke the winning credential. */
  async refresh(token: string): Promise<SessionResult> {
    const id = refreshIdentity(token);
    const now: Date = new Date();
    const found = await this.sessions.findOne({ _id: id, refreshTokenHash: hashCredential(token), revokedAt: null, expiresAt: { $gt: now } }).exec();
    if (!found) throw new ApiException(401, 'INVALID_SESSION', 'Refresh session is expired or already rotated');
    const user = requireActive(await this.users.findById(found.userId).exec());
    const next: string = `${id.toHexString()}.${randomBytes(32).toString('base64url')}`;
    const result = await this.sessions.updateOne({ _id: id, refreshTokenHash: hashCredential(token), revokedAt: null, expiresAt: { $gt: now } }, { $set: { refreshTokenHash: hashCredential(next) }, $max: { lastAuthenticatedAt: now, expiresAt: new Date(now.getTime() + IDLE_MS) }, $inc: { revision: 1 } }).exec();
    if (result.modifiedCount !== 1) throw new ApiException(401, 'INVALID_SESSION', 'Refresh session is expired or already rotated');
    return { actor: actorOf(user), credentials: { access: await this.signAccess(user._id, id), refresh: next } };
  }

  /** ACC-06: revoke by verified opaque credential; do not require an unexpired access JWT to log out. */
  async logout(token: string): Promise<void> {
    if (!token) return;
    const id = refreshIdentity(token);
    const session = await this.sessions.findOne({ _id: id, refreshTokenHash: hashCredential(token) }).exec();
    if (!session) throw new ApiException(401, 'INVALID_SESSION', 'Refresh session is invalid');
    await this.sessions.updateOne({ _id: id, revokedAt: null }, { $set: { revokedAt: new Date() }, $inc: { revision: 1 } }).exec();
  }

  /** ACC-08: verify the current credential and atomically revoke all sessions on replacement. */
  async changePassword(accountId: string, input: ChangePasswordDto): Promise<void> {
    const candidate: ChangePasswordDto = plainToInstance(ChangePasswordDto, input);
    if (!Types.ObjectId.isValid(accountId) || validateSync(candidate, { whitelist: true, forbidNonWhitelisted: true }).length) throw new BadRequestException('Password change input is invalid');
    const user = requireActive(await this.users.findById(accountId).select('+passwordHash').exec());
    if (typeof user.passwordHash !== 'string' || !await verifyPassword(candidate.currentPassword, user.passwordHash)) throw new ApiException(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
    const passwordHash: string = await hashPassword(candidate.newPassword);
    const now: Date = new Date();
    await this.connection.transaction(async (session): Promise<void> => {
      const updated = await this.users.updateOne({ _id: user._id, revision: user.revision, status: 'Active' }, { $set: { passwordHash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null }, $inc: { revision: 1 } }, { session }).exec();
      if (updated.modifiedCount !== 1) throw new ApiException(409, 'ACCOUNT_CHANGED', 'Account changed during password replacement; retry');
      await this.sessions.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: now }, $inc: { revision: 1 } }, { session }).exec();
    });
  }

  /** ACC-18: explicit idempotent admin setup never resets existing credentials or elevates a traveller. */
  async seedAdministrator(email: string, password: string): Promise<Actor> {
    if (!isEmail(email.trim())) throw new Error('ADMIN_EMAIL must be a valid email address');
    if (!/^(?=.*[A-Za-z])(?=.*\d)[\s\S]{8,128}$/.test(password)) throw new Error('ADMIN_PASSWORD must satisfy the course password rules');
    const emailNormalized: string = email.trim().toLowerCase();
    const existing = await this.users.findOne({ emailNormalized }).exec();
    if (existing) {
      if (existing.role !== 'Administrator') throw new ApiException(409, 'ACCOUNT_ROLE_CONFLICT', 'Admin seed email belongs to another account role');
      return actorOf(existing);
    }
    const user = await this.users.create({ eligibilityEpoch: 0, eligibilityChangedAt: new Date(), name: 'Administrator', email: email.trim(), emailNormalized, passwordHash: await hashPassword(password), phone: null, preferredCurrency: PLATFORM_CURRENCY, role: 'Administrator', status: 'Active', moderatorAssignment: null, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0 });
    return actorOf(user);
  }

  /** ACC-12/15/16: private credential fields never leave the owning account boundary. */
  async readBookingEligibility(accountId: string, scope?: TransactionScope): Promise<AccountEligibility> {
    if (!Types.ObjectId.isValid(accountId)) throw new BadRequestException('Account identity must be a valid application ID');
    const user: AccountEligibilityRecord | null = await this.users.findById(accountId).session(scope ? transactionSession(this.connection, scope) : null).select(eligibilityFields).lean<AccountEligibilityRecord>().exec();
    if (!user) throw new ApiException(404, 'ACCOUNT_NOT_FOUND', 'Booking account does not exist');
    return eligibilityOf(user, this.identity.enabled);
  }
  /** GEN-13: the current account status for visibility checks (for example a deactivated author's media); null if absent. */
  async readAccountStatus(accountId: string): Promise<'Active' | 'Suspended' | 'Deactivated' | null> {
    if (!Types.ObjectId.isValid(accountId)) throw new BadRequestException('Account identity must be a valid application ID');
    const user = await this.users.findById(accountId).select('status').lean<Pick<UserRecord, 'status'>>().exec();
    return user?.status ?? null;
  }

  /** ACC-12/15/16: confirmation and lifecycle writers serialize through this account revision in the same transaction. */
  async guardBookingEligibility(accountId: string, acceptedEpoch: number, scope: TransactionScope): Promise<AccountEligibility> {
    if (!Types.ObjectId.isValid(accountId) || !Number.isSafeInteger(acceptedEpoch) || acceptedEpoch < 0) throw new BadRequestException('Booking eligibility requires a valid account ID and non-negative integer epoch');
    const user: AccountEligibilityRecord | null = await this.users.findOneAndUpdate({ _id: accountId, role: 'RegisteredUser', status: 'Active', mustChangePassword: false, eligibilityEpoch: acceptedEpoch }, { $inc: { revision: 1 } }, { session: transactionSession(this.connection, scope), returnDocument: 'after', timestamps: false }).select(eligibilityFields).lean<AccountEligibilityRecord>().exec();
    if (!user) throw new ApiException(409, 'BOOKING_ACCOUNT_INELIGIBLE', 'Booking account is no longer an eligible traveller at the accepted epoch');
    return eligibilityOf(user, this.identity.enabled);
  }

  /**
   * ACC-02, ACC-12/15/16: the guard a NEW hold takes in its transaction. Same as guardBookingEligibility and, with the
   * identity bonus enabled, also requires a verified email, so verification cannot be skipped by a racing request.
   * Confirming an existing hold keeps guardBookingEligibility, so holds made before the bonus was enabled stay payable.
   */
  async guardNewBookingEligibility(accountId: string, acceptedEpoch: number, scope: TransactionScope): Promise<AccountEligibility> {
    if (!Types.ObjectId.isValid(accountId) || !Number.isSafeInteger(acceptedEpoch) || acceptedEpoch < 0) throw new BadRequestException('Booking eligibility requires a valid account ID and non-negative integer epoch');
    const verified: Record<string, unknown> = this.identity.enabled ? { emailVerifiedAt: { $type: 'date' } } : {};
    const user: AccountEligibilityRecord | null = await this.users.findOneAndUpdate({ _id: accountId, role: 'RegisteredUser', status: 'Active', mustChangePassword: false, eligibilityEpoch: acceptedEpoch, ...verified }, { $inc: { revision: 1 } }, { session: transactionSession(this.connection, scope), returnDocument: 'after', timestamps: false }).select(eligibilityFields).lean<AccountEligibilityRecord>().exec();
    if (!user) throw new ApiException(409, 'BOOKING_ACCOUNT_INELIGIBLE', 'Booking account is no longer an eligible, verified traveller at the accepted epoch');
    return eligibilityOf(user, this.identity.enabled);
  }

  /** GEN-01-B: the current address and name for the email outbox; null when the account no longer receives email. */
  async readEmailRecipient(accountId: string): Promise<EmailRecipient | null> {
    if (!Types.ObjectId.isValid(accountId)) throw new Error('An email recipient must be an application account id');
    const user: Pick<UserRecord, 'email' | 'name' | 'status'> | null = await this.users.findById(accountId).select('email name status').lean<Pick<UserRecord, 'email' | 'name' | 'status'>>().exec();
    if (user === null || user.status === 'Deactivated') return null;
    return { email: user.email, name: user.name };
  }

  /**
   * ITN-21, ACC-12/16: guard a public author inside the caller's transaction. The guarded revision write makes a
   * concurrent deactivation (a lifecycle write to the same account) conflict, so a public action such as cloning never
   * commits after the author's deactivation wins. Active and Suspended authors stay public; returns null when the
   * author is deactivated or missing, and the caller decides how to conceal that. Account records never leave Accounts.
   */
  async guardPublicAuthor(accountId: string, scope: TransactionScope): Promise<PublicAuthorSummary | null> {
    if (!Types.ObjectId.isValid(accountId)) throw new BadRequestException('Author identity must be a valid application ID');
    const user: PublicAuthorRecord | null = await this.users.findOneAndUpdate({ _id: accountId, status: { $ne: 'Deactivated' } }, { $inc: { revision: 1 } }, { session: transactionSession(this.connection, scope), returnDocument: 'after', timestamps: false }).select('_id name status').lean<PublicAuthorRecord>().exec();
    return user === null ? null : publicAuthorSummary(user._id.toHexString(), user.name, user.status);
  }

  /** BLG-12: expose only an eligible author's public name and registration time. */
  async readPublicAuthorProfile(accountId: string): Promise<PublicAuthorProfile> {
    if (!Types.ObjectId.isValid(accountId)) throw new BadRequestException('Author identity must be a valid application ID');
    const user: Pick<UserRecord, '_id' | 'name' | 'createdAt'> | null = await this.users.findOne({ _id: accountId, status: { $ne: 'Deactivated' } }).select('_id name createdAt').lean<Pick<UserRecord, '_id' | 'name' | 'createdAt'>>().exec();
    if (user === null) throw new ApiException(404, 'NOT_FOUND', 'Author not found');
    return { accountId: user._id.toHexString(), displayName: user.name, joinedAt: user.createdAt };
  }

  /** ACC-12/16, BLG-07: safe batch attribution includes Deleted user labels while withholding private account data. */
  async readPublicAuthors(accountIds: readonly string[]): Promise<readonly PublicAuthorSummary[]> {
    if (!accountIds.every((accountId: string): boolean => Types.ObjectId.isValid(accountId))) throw new BadRequestException('Author identities must be valid application IDs');
    const uniqueIds: readonly string[] = [...new Set(accountIds.map((accountId: string): string => new Types.ObjectId(accountId).toHexString()))];
    const users: PublicAuthorRecord[] = await this.users.find({ _id: { $in: uniqueIds } }).select('_id name status').lean<PublicAuthorRecord[]>().exec();
    if (users.length !== uniqueIds.length) throw new ApiException(404, 'AUTHOR_NOT_FOUND', 'One or more requested authors do not exist');
    return users.map((user: PublicAuthorRecord): PublicAuthorSummary => publicAuthorSummary(user._id.toHexString(), user.name, user.status));
  }

  /** BLG-07, ACC-12: resolve literal case-insensitive author-name matches before content pagination. */
  async findPublicAuthorIdsByName(searchText: string): Promise<readonly string[]> {
    const normalized: string = searchText.trim();
    if (normalized.length === 0) throw new BadRequestException('Author search text must not be empty');
    const literalPattern: string = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const users: Pick<UserRecord, '_id'>[] = await this.users.find({ status: { $ne: 'Deactivated' }, name: { $regex: literalPattern, $options: 'i' } }).select('_id').lean<Pick<UserRecord, '_id'>[]>().exec();
    return users.map((user: Pick<UserRecord, '_id'>): string => user._id.toHexString());
  }
  private signAccess(userId: Types.ObjectId, sessionId: Types.ObjectId): Promise<string> {
    return this.jwt.signAsync({ sub: userId.toHexString(), sid: sessionId.toHexString() });
  }
}
