'use client';

/**
 * A one-time message carried from the evidence page back to the queue after a delete, kept in this tab's
 * sessionStorage only until the queue reads it. It holds no personal data.
 */
const noticeKey: string = 'travel-moderation-notice';

export function leaveNotice(message: string): void {
  window.sessionStorage.setItem(noticeKey, message);
}

/** Reads without removing, so React's development double effect run still sees it; clearNotice runs on unmount. */
export function readNotice(): string {
  return window.sessionStorage.getItem(noticeKey) ?? '';
}

export function clearNotice(): void {
  window.sessionStorage.removeItem(noticeKey);
}
