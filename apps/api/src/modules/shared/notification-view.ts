import type { NotificationView, NotificationViewKind } from './shared.contracts';
import type { NotificationMessage, NotificationRecord, NotificationSubjectKind } from './shared.types';

const viewKinds: Readonly<Record<NotificationMessage['kind'], NotificationViewKind>> = {
    BookingConfirmation: 'BookingConfirmed',
    BookingCancellation: 'BookingCancelled',
    Refund: 'RefundStatus',
    FlightScheduleChange: 'FlightScheduleChanged',
    FlightModification: 'FlightBookingModified',
    AccountStatusChange: 'AccountStatusChanged',
    ProviderStatusChange: 'ProviderStatusChanged',
};

const viewSubjectKinds: Readonly<Record<NotificationSubjectKind, NotificationView['subjectKind']>> = {
    FlightBooking: 'FlightBooking',
    HotelBooking: 'HotelBooking',
    Flight: 'Flight',
    User: 'Account',
    Airline: 'Airline',
    Hotel: 'Hotel',
};

function formatPlatformMoney(amountMinor: number): string {
    return `EGP ${Math.floor(amountMinor / 100)}.${String(amountMinor % 100).padStart(2, '0')}`;
}

const providerStatusVerbs: Readonly<Record<'Active' | 'Suspended' | 'Deactivated', string>> = {
    Active: 'reactivated',
    Suspended: 'suspended',
    Deactivated: 'deactivated',
};

/** GEN-01/ACC-15: provider-status notices reach travellers and moderators alike, so they name the provider type, not the reader. */
function providerNoun(subjectKind: NotificationSubjectKind): string {
    if (subjectKind === 'Airline') return 'airline';
    if (subjectKind === 'Hotel') return 'hotel';
    throw new Error(`A provider status notification must concern an Airline or a Hotel, not ${subjectKind}`);
}

/**
 * GEN-01: the catalog `Notification.message` is plain text. The contract does not define the wording, so each
 * stored typed message renders one sentence from its own safe facts only (no provider payloads or internal ids).
 */
export function notificationText(message: NotificationMessage, subjectKind: NotificationSubjectKind): string {
    switch (message.kind) {
        case 'BookingConfirmation':
            return `Booking ${message.bookingReference} is confirmed.`;
        case 'BookingCancellation':
            return `Booking ${message.bookingReference} was cancelled.`;
        case 'Refund': {
            const booking: string = message.bookingKind === 'Flight' ? 'flight booking' : 'hotel booking';
            const target: string = message.bookingReference === null ? `a ${booking}` : `${booking} ${message.bookingReference}`;
            const outcome: string = message.status === 'Refunded' ? 'was completed' : 'failed';
            return `Your refund of ${formatPlatformMoney(message.amountMinor)} for ${target} ${outcome}.`;
        }
        case 'FlightModification': {
            const difference: number = message.replacementTotalMinor - message.originalTotalMinor;
            const financial: string = difference > 0 ? ' The additional payment was ' + formatPlatformMoney(difference) + '.'
                : difference < 0 ? ' A fare refund of ' + formatPlatformMoney(-difference) + ' is owed; check your refund status.' : ' No fare difference was charged.';
            return 'Booking ' + message.bookingReference + ' changed from flight ' + message.originalFlightNumber + ' to ' + message.replacementFlightNumber +
                ', departing ' + message.departureAt.toISOString() + ' (UTC). New total: ' + formatPlatformMoney(message.replacementTotalMinor) + '.' + financial;
        }
        case 'FlightScheduleChange':
            return `Flight ${message.flightNumber} now departs at ${message.departureAt.toISOString()} and arrives at ${message.arrivalAt.toISOString()} (UTC).`;
        case 'AccountStatusChange':
            return `Your account status is now ${message.status}. Reason: ${message.reason}`;
        case 'ProviderStatusChange':
            return `The ${providerNoun(subjectKind)} associated with this notification has been ${providerStatusVerbs[message.status]}. Reason: ${message.reason}`;
    }
}

/** GEN-01: maps a stored notification to the catalog `Notification` read shape. */
export function toNotificationView(record: NotificationRecord): NotificationView {
    return {
        id: record._id.toHexString(),
        kind: viewKinds[record.kind],
        subjectKind: viewSubjectKinds[record.subjectKind],
        subjectId: record.subjectId.toHexString(),
        message: notificationText(record.messageData, record.subjectKind),
        createdAt: record.createdAt.toISOString(),
        readAt: record.readAt ? record.readAt.toISOString() : null,
    };
}
