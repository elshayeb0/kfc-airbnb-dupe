import { DynamicModule, Global, Module } from '@nestjs/common';
import type { NotificationMessage } from './shared.types';

/** GEN-01-B: whether required notifications also get an email copy (BONUS_IDENTITY_ENABLED). */
export interface EmailFeature {
  readonly notificationCopies: boolean;
}
export const EMAIL_FEATURE: unique symbol = Symbol('EMAIL_FEATURE');

/**
 * GEN-01-B: makes the email feature flag available to Shared's static NotificationService without giving SharedModule
 * configuration. Registered once by the application; isolated module fixtures without it keep email copies off.
 */
@Global()
@Module({})
export class EmailFeatureModule {
  static register(enabled: boolean): DynamicModule {
    const feature: EmailFeature = { notificationCopies: enabled };
    return { module: EmailFeatureModule, providers: [{ provide: EMAIL_FEATURE, useValue: feature }], exports: [EMAIL_FEATURE] };
  }
}

/** GEN-01-B: one subject per GEN-01 notification kind; the body is the same plain sentence the in-app notice shows. */
export const notificationEmailSubjects: Readonly<Record<NotificationMessage['kind'], string>> = {
  BookingConfirmation: 'Your GIU Airbnb booking is confirmed',
  BookingCancellation: 'Your GIU Airbnb booking was cancelled',
  Refund: 'An update on your GIU Airbnb refund',
  FlightScheduleChange: 'Your flight schedule changed',
  FlightModification: 'Your GIU Airbnb flight booking was modified',
  AccountStatusChange: 'Your GIU Airbnb account status changed',
  ProviderStatusChange: 'A provider you manage changed status',
};
