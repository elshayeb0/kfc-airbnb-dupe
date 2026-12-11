const VALIDATION_ORIGIN = 'https://aero.invalid';

const ALLOWED_PATH =
  /^\/(hotels|flights|checkout|itineraries|posts|admin|notifications)(\/|$)/;

/**
 * Only internal application destinations are permitted.
 * Destination validation never replaces route authorization.
 */
export function safeReturnDestination(
  value: unknown,
): string | null {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 2048 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    (value.includes('\\') || Array.from(value).some(character => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    }))
  ) return null;

  try {
    const url = new URL(value, VALIDATION_ORIGIN);

    if (
      url.origin !== VALIDATION_ORIGIN ||
      url.username ||
      url.password ||
      !ALLOWED_PATH.test(url.pathname) ||
      /%(?:2f|5c|00)/i.test(url.pathname)
    ) return null;

    const destination = url.pathname + url.search + url.hash;

    return destination.length <= 2048 ? destination : null;
  } catch {
    return null;
  }
}
