# Rollback

## Application

1. In Vercel, open **Deployments**, pick the last known-good deployment and choose **Promote to Production** (or redeploy that commit).
2. Re-run the smoke checks in `release-checklist.md`.

## Database

Migrations are additive (new tables, columns with defaults, indexes). Older application code ignores new columns, so rolling the application back does **not** require rolling the database back.

- **Never** roll back migrations destructively (no `DROP COLUMN`, `DROP TABLE` or manual deletion of rows from `_prisma_migrations`). Data written by the new release would be lost.
- If a migration itself is faulty, fix forward with a new additive migration.

## Billing reconciliation

After a rollback, check money-affecting state against the providers:

1. Compare `BillingEvent` rows for the incident window with Stripe/Razorpay dashboards (payments, refunds, cancellations).
2. Webhooks received while the old code was live may have been ignored; replay missed events from the provider dashboard (events are idempotent by `externalEventId`).
3. Reservations: AI credit reservations (`AiOperationLedger.status = 'RESERVED'`) older than 15 minutes are released automatically by the maintenance cycle. After a rollback to code that predates reservations, release any remaining rows manually through `releaseStaleReservations` or support tooling so users get their credits back.
4. Confirm users who cancelled or deleted their account during the window no longer have an active Stripe subscription.
