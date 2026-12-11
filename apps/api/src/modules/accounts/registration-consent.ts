export const REGISTRATION_TERMS_VERSION = '2026-11-10';
export const REGISTRATION_PRIVACY_VERSION = '2026-11-10';

export interface RegistrationConsent {
  acceptedAt: Date;
  termsVersion: string;
  privacyVersion: string;
}

export function registrationConsentAt(
  acceptedAt: Date,
): RegistrationConsent {
  return {
    acceptedAt,
    termsVersion: REGISTRATION_TERMS_VERSION,
    privacyVersion: REGISTRATION_PRIVACY_VERSION,
  };
}
