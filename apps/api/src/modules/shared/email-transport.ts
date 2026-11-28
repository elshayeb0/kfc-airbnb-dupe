import { createTransport, type Transporter } from 'nodemailer';
import type { SmtpConfig } from '../../platform/config';

/** GEN-01-B: injection tokens for the outbox worker's ports. */
export const EMAIL_TRANSPORT: unique symbol = Symbol('EMAIL_TRANSPORT');
export const EMAIL_RECIPIENT_DIRECTORY: unique symbol = Symbol('EMAIL_RECIPIENT_DIRECTORY');

/** GEN-01-B: one rendered message ready for SMTP. */
export interface OutgoingEmail {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly messageId: string;
}

/**
 * GEN-01-B: the SMTP port. It resolves with the server's final reply (printable, at most 200 characters, for example
 * `250 Accepted [STATUS=new MSGID=...]`); a failure is an EmailSendError with a sanitized code, never credentials.
 */
export interface EmailTransport {
  send(email: OutgoingEmail): Promise<string>;
}

/** GEN-01-B: keep a provider reply short and printable before it is stored. */
export function sanitizeProviderResponse(response: unknown): string {
  return typeof response === 'string' ? response.replace(/[^ -~]/g, ' ').slice(0, 200) : '';
}

/** GEN-01-B: where an outbox recipient's current address comes from (implemented by Accounts; Shared never reads users). */
export interface EmailRecipient {
  readonly email: string;
  readonly name: string;
}
export interface EmailRecipientDirectory {
  /** The current address and name, or null when the account no longer receives email (missing or deactivated). */
  readEmailRecipient(accountId: string): Promise<EmailRecipient | null>;
}

/**
 * GEN-01-B: a sanitized SMTP failure. `permanent` is true for a 5xx reply (the server refused this message for good);
 * every other failure, including a timeout after the message was sent, is transient and may be retried, so ordinary
 * SMTP can deliver a duplicate after an ambiguous outcome (the stable Message-ID lets clients collapse it).
 */
export class EmailSendError extends Error {
  constructor(readonly code: string, readonly permanent: boolean) {
    super(`SMTP delivery failed (${code})`);
    this.name = 'EmailSendError';
  }
}

interface SmtpFailure {
  readonly responseCode?: unknown;
  readonly code?: unknown;
}

/** GEN-01-B: keep only a short reply or error code from a provider failure; messages may echo addresses or secrets. */
export function sanitizeSmtpFailure(error: unknown): EmailSendError {
  const failure: SmtpFailure = typeof error === 'object' && error !== null ? error : {};
  if (typeof failure.responseCode === 'number' && Number.isInteger(failure.responseCode)) {
    return new EmailSendError(`SMTP_${failure.responseCode}`, failure.responseCode >= 500 && failure.responseCode < 600);
  }
  if (typeof failure.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(failure.code)) return new EmailSendError(failure.code, false);
  return new EmailSendError('SMTP_ERROR', false);
}

/** GEN-01-B: nodemailer SMTP adapter with bounded connection, greeting and socket timeouts. */
export class NodemailerEmailTransport implements EmailTransport {
  private readonly transporter: Transporter;

  constructor(smtp: SmtpConfig) {
    this.transporter = createTransport({
      host: smtp.host, port: smtp.port, secure: smtp.secure,
      ...(smtp.user === null || smtp.pass === null ? {} : { auth: { user: smtp.user, pass: smtp.pass } }),
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000, logger: false, debug: false,
    });
  }

  async send(email: OutgoingEmail): Promise<string> {
    let info: { readonly response?: unknown };
    try {
      info = await this.transporter.sendMail({ from: email.from, to: email.to, subject: email.subject, text: email.text, html: email.html, messageId: email.messageId });
    } catch (error: unknown) {
      throw sanitizeSmtpFailure(error);
    }
    return sanitizeProviderResponse(info.response);
  }
}

/** GEN-01-B: used when the identity bonus is disabled; the worker never starts, so this is never called. */
export class DisabledEmailTransport implements EmailTransport {
  send(): Promise<string> {
    return Promise.reject(new EmailSendError('EMAIL_DISABLED', true));
  }
}
