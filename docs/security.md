# Security behaviour

## Sign-in backoff

- From the fifth consecutive wrong password, the account is locked for 1, 2, 4, 8 and then 15
  minutes. Attempts made during a lock are refused and do not extend it.
- A locked account answers exactly like a wrong password, so the lock is not visible to the caller.
- A successful sign-in, a password reset or a password change clears the count.
- The per-address limit of 20 sign-in requests per 15 minutes still applies.
- The count is in the `LoginThrottle` table. If it cannot be read or written (for example before
  the migration is applied), sign-in continues. A lock that the same server instance has already
  seen is still honoured.
- Known limit: someone who knows an email address can keep that account locked by sending one
  wrong password each time a lock ends. A password reset clears the current lock.

## Administrator re-authentication

Changing AI providers, AI settings or Gemini pool keys needs either the administrator's password
in the request, or a session created by entering the password in the last 10 minutes. Refreshing
an access token does not count. Without either, the API answers `403 RECENT_AUTH_REQUIRED`.
The data download uses the same 10 minute rule.

## Refresh cookie

With `SESSION_COOKIE_SAME_SITE=auto` the attribute is chosen for each request:

| Request | Cookie |
| --- | --- |
| No `Origin`, or `Origin` host equal to the API host | `SameSite=Lax` |
| Another origin allowed by CORS, over HTTPS | `SameSite=None; Secure` |

The API host is `X-Forwarded-Host` behind a trusted proxy, otherwise `Host`. An explicit
`strict`, `lax` or `none` overrides this.

## Payment webhooks

`POST /api/v1/billing/webhooks/stripe` and `/razorpay` share a limit of 1000 requests per 15
minutes per address and are not counted by the global limit. Every delivery is still
signature-checked and duplicate events are ignored.

## Signup

Addresses at known disposable-mail domains are refused (`backend/src/utils/disposableEmail.ts`).
Referrals use the same list.

## Secret scan

`npm run check:secrets` runs in CI. It checks tracked files for private keys, AWS, Stripe live,
Slack, GitHub and Google credentials, and for committed environment files other than `*.example`.
It does not read the git history, and it does not recognise every provider's key format.

If it reports a test fixture, make the fake value shorter than a real one. Add to the script's
allowlist only values that are publicly documented as fake, with the reason. If a real value was
committed, rotate it: removing it from the file is not enough.

## Dependency advisories

`domutils` below version 4.1 had high-severity advisories (CPU exhaustion and stack overflow on
deeply nested HTML), reached through `html-to-text`. A root `overrides` entry pins it to `^4.1.2`,
and `npm audit --omit=dev` reported no vulnerabilities after the change.

`htmlparser2` still declares `domutils` 3, so remove the override once `html-to-text` moves to a
parser release that depends on version 4. Version 4 ships only as an ES module; the backend
imports `html-to-text` as an ES module, so no `require()` of it happens.
