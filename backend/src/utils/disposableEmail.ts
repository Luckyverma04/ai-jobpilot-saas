const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'tempmail.com',
  'temp-mail.org',
  '10minutemail.com',
  'yopmail.com',
  'trashmail.com',
  'throwawaymail.com',
  'dispostable.com',
  'getnada.com',
  'fakeinbox.com',
  'sharklasers.com',
  'maildrop.cc',
  'mintemail.com',
  'emailondeck.com',
  'burnermail.io',
]);

export function isDisposableEmail(rawEmail: string): boolean {
  const clean = rawEmail.trim().toLowerCase();
  const at = clean.lastIndexOf('@');
  return at >= 0 && DISPOSABLE_EMAIL_DOMAINS.has(clean.slice(at + 1));
}
