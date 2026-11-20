import type { NotificationView, NotificationViewKind } from './shared.contracts';
import type { NotificationMessage, NotificationRecord, NotificationSubjectKind } from './shared.types';

const viewKinds: Readonly<Record<NotificationMessage['kind'], NotificationViewKind>> = {
    BookingConfirmation: 'BookingConfirmed',
    BookingCancellation: 'BookingCancelled',
    Refund: 'RefundStatus',
    FlightScheduleChange: 'FlightScheduleChanged',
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

function usd(amountUsdMinor: number): string {
    return `USD ${Math.floor(amountUsdMinor / 100)}.${String(amountUsdMinor % 100).padStart(2, '0')}`;
}

/**
 * GEN-01: the catalog `Notification.message` is plain text. The contract does not define the wording, so each
 * stored typed message renders one sentence from its own safe facts only (no provider payloads or internal ids).
 */
export function notificationText(message: NotificationMessage): string {
    switch (message.kind) {
        case 'BookingConfirmation':
            return `Booking ${message.bookingReference} is confirmed.`;
        case 'BookingCancellation':
            return `Booking ${message.bookingReference} was cancelled.`;
        case 'Refund': {
            const booking: string = message.bookingKind === 'Flight' ? 'flight booking' : 'hotel booking';
            const target: string = message.bookingReference === null ? `a ${booking}` : `${booking} ${message.bookingReference}`;
            const outcome: string = message.status === 'Refunded' ? 'was completed' : 'failed';
            return `Your refund of ${usd(message.amountUsdMinor)} for ${target} ${outcome}.`;
        }
        case 'FlightScheduleChange':
            return `Flight ${message.flightNumber} now departs at ${message.departureAt.toISOString()} and arrives at ${message.arrivalAt.toISOString()} (UTC).`;
        case 'AccountStatusChange':
            return `Your account status is now ${message.status}. Reason: ${message.reason}`;
        case 'ProviderStatusChange':
            return `Your provider status is now ${message.status}. Reason: ${message.reason}`;
    }
}

/** GEN-01: maps a stored notification to the catalog `Notification` read shape. */
export function toNotificationView(record: NotificationRecord): NotificationView {
    return {
        id: record._id.toHexString(),
        kind: viewKinds[record.kind],
        subjectKind: viewSubjectKinds[record.subjectKind],
        subjectId: record.subjectId.toHexString(),
        message: notificationText(record.messageData),
        createdAt: record.createdAt.toISOString(),
        readAt: record.readAt ? record.readAt.toISOString() : null,
    };
}
