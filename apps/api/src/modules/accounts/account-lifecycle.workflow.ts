import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { runDatabaseTransaction, TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { AccountsService, TravellerStatusChange } from './accounts.service';
import { UserProfileDto } from './accounts.dto';
import { AdminBookingFilters, parseAdminBookingQuery } from './admin-booking-query';
import type { AdminBookingDomainPage, AdminBookingSummary, BookingHoldInvalidation, BookingLifecycleOperations, LifecycleProviderKind, LifecycleProviderStatus, ProviderStatusChange } from './booking-lifecycle.contracts';
import type { ModeratorStatusAction } from './moderator-lifecycle';
import type { AccountStatus } from './actor';
import { AuditService } from '../shared/audit.service';
import { NotificationService } from '../shared/notification.service';
import { FlightAccountLifecycleService } from '../flights/flight-account-lifecycle.service';
import { summarizeRefundRows } from '../payments/refund-summary.rules';
import { ADMIN_BOOKING_REFUND_READER, AdminBookingRefundReader, RefundStatusRead } from '../payments/payment.contracts';
import { HotelAccountLifecycleService } from '../hotels/hotel-account-lifecycle.service';

interface AdminBookingPage {
  readonly items: readonly AdminBookingSummary[];
  readonly page: number;
  readonly pageSize: 10;
  readonly total: number;
}

@Injectable()
export class AccountLifecycleWorkflow {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly accounts: AccountsService,
    private readonly flights: FlightAccountLifecycleService,
    private readonly hotels: HotelAccountLifecycleService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    @Inject(ADMIN_BOOKING_REFUND_READER) private readonly payments: AdminBookingRefundReader,
  ) {}

  /** ACC-15/16: transition the account independently of any provider's status. */
  suspend(input: ModeratorStatusAction): Promise<UserProfileDto> {
    return this.changeAccount(input, 'Suspended');
  }

  /** ACC-15/16: restore access without reviving revoked sessions or released inventory. */
  reactivate(input: ModeratorStatusAction): Promise<UserProfileDto> {
    return this.changeAccount(input, 'Active');
  }

  private async changeAccount(input: ModeratorStatusAction, status: 'Active' | 'Suspended'): Promise<UserProfileDto> {
    const reason: string = this.confirmReason(input);
    const traveller: UserProfileDto | null = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<UserProfileDto | null> => {
      await this.accounts.requireAdministrator(input.actorId, scope);
      const target = await this.accounts.readBookingEligibility(input.targetId, scope);
      if (target.role !== 'RegisteredUser') return null;
      await this.accounts.guardAdministrator(input.actorId, scope);
      const now: Date = new Date();
      const result: TravellerStatusChange = await this.accounts.changeTravellerStatus(input.targetId, status, now, scope);
      if (result.changed) {
        if (status === 'Suspended') await this.invalidateTraveller(input.targetId, result.eligibilityEpoch, now, scope);
        await this.recordAccountChange(input.actorId, input.targetId, result.revision, status, reason, input.correlationId, now, scope);
      }
      return result.profile;
    });
    if (traveller) return traveller;
    return status === 'Suspended' ? this.accounts.suspendModerator(input) : this.accounts.reactivateModerator(input);
  }

  /** ACC-12: the eligibility write and booking reads share the payment confirmation fence. */
  deactivateSelf(accountId: string, confirmed: true, correlationId: string): Promise<void> {
    if (confirmed !== true) throw new BadRequestException('Confirm account deactivation');
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const now: Date = new Date();
      const result: TravellerStatusChange = await this.accounts.changeTravellerStatus(accountId, 'Deactivated', now, scope);
      if (await this.flights.hasIncompleteConfirmedBooking(accountId, now, scope) || await this.hotels.hasIncompleteConfirmedBooking(accountId, now, scope)) {
        throw new ApiException(409, 'STATE_CONFLICT', 'Finish all confirmed travel before deactivating your account');
      }
      await this.invalidateTraveller(accountId, result.eligibilityEpoch, now, scope);
      await this.recordAccountChange(accountId, accountId, result.revision, 'Deactivated', 'Self-deactivation', correlationId, now, scope);
    });
  }

  /** ACC-15: provider status, inventory release, audit and recipient effects commit together. */
  changeProvider(input: ModeratorStatusAction, kind: LifecycleProviderKind, status: LifecycleProviderStatus): Promise<void> {
    const reason: string = this.confirmReason(input);
    const domain: BookingLifecycleOperations = kind === 'Airline' ? this.flights : this.hotels;
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      await this.accounts.guardAdministrator(input.actorId, scope);
      const now: Date = new Date();
      const changed: ProviderStatusChange | null = await domain.setProviderStatus(input.targetId, status, now, scope);
      if (!changed) return;

      const travellers: readonly string[] = await domain.listAffectedProviderTravellers(input.targetId, now, scope);
      const moderatorIds: readonly string[] = await this.accounts.listProviderModerators(kind, input.targetId, scope);
      if (status === 'Deactivated') {
        await domain.invalidatePendingHolds({ target: kind, id: input.targetId, eligibilityEpoch: changed.eligibilityEpoch, effectiveAt: now }, scope);
      }
      await this.audit.append({
        actorId: input.actorId, action: 'ProviderStatusChanged', targetKind: kind, targetId: input.targetId,
        occurredAt: now, correlationId: input.correlationId, reason,
      }, scope);
      for (const recipientId of new Set([...travellers, ...moderatorIds])) {
        await this.notifications.append({
          recipientId, sourceEventId: `provider-status:${kind}:${input.targetId}:${changed.revision}`,
          subjectKind: kind, subjectId: input.targetId, message: { kind: 'ProviderStatusChange', status, reason },
        }, scope);
      }
    });
  }

  /** ACC-17: stable ten-result pages over current owner-domain booking reads. */
  listBookings(actorId: string, input: unknown): Promise<AdminBookingPage> {
    const filters: AdminBookingFilters = parseAdminBookingQuery(input);
    const limit: number = Math.min(Number.MAX_SAFE_INTEGER, filters.page * 10);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<AdminBookingPage> => {
      await this.accounts.requireAdministrator(actorId, scope);
      const empty: AdminBookingDomainPage = { items: [], total: 0 };
      const flights: AdminBookingDomainPage = filters.type === 'Hotel' ? empty : await this.flights.listAdminBookings(filters, limit, scope);
      const hotels: AdminBookingDomainPage = filters.type === 'Flight' ? empty : await this.hotels.listAdminBookings(filters, limit, scope);
      const total: number = flights.total + hotels.total;
      const offset: number = (filters.page - 1) * 10;
      if (offset >= total) return { items: [], total, page: filters.page, pageSize: 10 };
      const items: AdminBookingSummary[] = [...flights.items, ...hotels.items].sort(
        (left: AdminBookingSummary, right: AdminBookingSummary): number =>
          right.travelStartDate.localeCompare(left.travelStartDate) || right.id.localeCompare(left.id) || right.kind.localeCompare(left.kind),
      ).slice(offset, limit);
      const refunds: readonly RefundStatusRead[] = await this.payments.listAdminBookingRefunds(
        actorId, items.map((item: AdminBookingSummary) => ({ bookingKind: item.kind, bookingId: item.id })), scope,
      );
      const byBooking: Map<string, RefundStatusRead[]> = new Map();
      for (const refund of refunds) {
        const key: string = refund.bookingKind + ':' + refund.bookingId;
        const rows: RefundStatusRead[] = byBooking.get(key) ?? [];
        rows.push(refund);
        byBooking.set(key, rows);
      }
      return {
        items: items.map((item: AdminBookingSummary): AdminBookingSummary => {
          const rows: RefundStatusRead[] = byBooking.get(item.kind + ':' + item.id) ?? [];
          if (rows.length === 0) return item;
          const single: RefundStatusRead | undefined = rows.length === 1 ? rows[0] : undefined;
          if (single) return { ...item, refund: { ...single, updatedAt: single.updatedAt.toISOString() } };
          const summary = summarizeRefundRows(rows);
          if (!summary) throw new Error('Missing multi-refund summary');
          return { ...item, refund: null, refundSummary: { ...summary, updatedAt: summary.updatedAt.toISOString() } };
        }),
        total, page: filters.page, pageSize: 10,
      };
    });
  }

  private async invalidateTraveller(id: string, eligibilityEpoch: number, effectiveAt: Date, scope: TransactionScope): Promise<void> {
    const input: BookingHoldInvalidation = { target: 'User', id, eligibilityEpoch, effectiveAt };
    await this.flights.invalidatePendingHolds(input, scope);
    await this.hotels.invalidatePendingHolds(input, scope);
  }

  private async recordAccountChange(actorId: string, targetId: string, revision: number, status: AccountStatus, reason: string, correlationId: string, now: Date, scope: TransactionScope): Promise<void> {
    await this.audit.append({
      actorId, targetKind: 'User', targetId, occurredAt: now, correlationId, reason,
      action: status === 'Suspended' ? 'AccountSuspended' : status === 'Active' ? 'AccountReactivated' : 'AccountDeactivated',
    }, scope);
    if (status !== 'Deactivated') {
      await this.notifications.append({
        recipientId: targetId, sourceEventId: `account-status:${targetId}:${revision}`,
        subjectKind: 'User', subjectId: targetId, message: { kind: 'AccountStatusChange', status, reason },
      }, scope);
    }
  }

  private confirmReason(input: ModeratorStatusAction): string {
    const reason: string = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (input.confirmed !== true || !reason || reason.length > 250) throw new BadRequestException('Confirmation and a reason of 1 to 250 characters are required');
    return reason;
  }
}
