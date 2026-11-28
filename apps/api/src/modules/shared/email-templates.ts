import type { EmailTemplate } from './persistence/email-outbox.schema';

/** GEN-01-B: a rendered message; every inserted value is escaped for HTML and stripped of line breaks for the subject. */
export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** GEN-01-B: the payload names a template needs; a missing field is a queued-data error, never a blank email. */
export class EmailTemplateDataError extends Error {
  constructor(template: EmailTemplate, field: string) {
    super(`Email template ${template} is missing ${field}`);
    this.name = 'EmailTemplateDataError';
  }
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function field(template: EmailTemplate, fields: Readonly<Record<string, string>>, name: string): string {
  const value: string | undefined = fields[name];
  if (value === undefined || value.length === 0) throw new EmailTemplateDataError(template, name);
  return value;
}

function compose(subject: string, greetingName: string, lines: readonly string[], link: { readonly label: string; readonly url: string } | null): RenderedEmail {
  const safeSubject: string = subject.replace(/[\r\n]+/g, ' ');
  const text: string = [`Hello ${greetingName},`, '', ...lines, ...(link === null ? [] : ['', `${link.label}: ${link.url}`]), '', 'GIU Airbnb'].join('\n');
  const paragraphs: string = lines.map((line: string): string => `<p>${escapeHtml(line)}</p>`).join('');
  const button: string = link === null ? '' : `<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a></p>`;
  const html: string = `<!doctype html><html><body><p>Hello ${escapeHtml(greetingName)},</p>${paragraphs}${button}<p>GIU Airbnb</p></body></html>`;
  return { subject: safeSubject, text, html };
}

/**
 * GEN-01-B/ACC-02/ACC-07: minimal plain templates. Links carry the token only in the URL the platform built; the
 * moderator invitation never contains a password (the administrator sends the temporary credential separately).
 */
export function renderEmail(template: EmailTemplate, recipientName: string, fields: Readonly<Record<string, string>>): RenderedEmail {
  switch (template) {
    case 'EmailVerification':
      return compose('Verify your GIU Airbnb email', recipientName, [
        'Please confirm this email address. The link works once and expires in 24 hours.',
        'You need a verified email before you can book flights or hotels.',
      ], { label: 'Verify my email', url: field(template, fields, 'link') });
    case 'PasswordReset':
      return compose('Reset your GIU Airbnb password', recipientName, [
        'Someone asked to reset the password of this account. The link works once and expires in 30 minutes.',
        'If it was not you, ignore this email; your password stays the same.',
      ], { label: 'Choose a new password', url: field(template, fields, 'link') });
    case 'Notification':
      return compose(field(template, fields, 'subject'), recipientName, [field(template, fields, 'message')], null);
    case 'ModeratorInvitation':
      return compose('Your GIU Airbnb moderator account', recipientName, [
        `An administrator created a ${field(template, fields, 'roleLabel')} account for ${field(template, fields, 'providerName')} with this email address.`,
        'Your administrator will send your temporary password separately. You must replace it when you first sign in.',
      ], { label: 'Sign in', url: field(template, fields, 'signInUrl') });
  }
}
