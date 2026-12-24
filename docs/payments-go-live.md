# Payments go-live checklist

For Lucky. Do the steps in order. Until step 6, the site stays in test mode.

## Before

- [ ] 1. Razorpay KYC and business registration are done, and Razorpay has enabled live mode.
- [ ] 2. In Vercel (Production), set `RAZORPAY_KEY_ID` (`rzp_live_…`), `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. In the Razorpay dashboard (live mode) add a webhook to `https://<your-domain>/api/v1/billing/webhooks/razorpay` with the same secret and the events `payment.captured`, `order.paid`, `payment.failed` and `refund.processed`.
- [ ] 3. Set `BUSINESS_GSTIN`, `BUSINESS_GSTIN_FROM` (your GST registration date, e.g. `2027-01-31`) and `BUSINESS_LEGAL_NAME` once registered. An invalid GSTIN, or a GSTIN without the date, stops the app from starting. Invoices issued before that date never show the GSTIN, and only invoices that show a GSTIN are titled "Tax Invoice".
  - Invoices currently extract GST at `GST_RATE_BPS` (default 1800, so 18%). If you are not GST-registered, set `GST_RATE_BPS=0` and ask your accountant before charging anyone.
  - The GSTIN and name are read when an invoice is viewed, not saved on it, so they also appear on older invoices.
- [ ] 4. Apply database migrations (`cd backend && npx prisma migrate deploy`), then confirm `npx prisma migrate status` says the schema is up to date.
- [ ] 5. Deploy, then open Admin and check **Payments mode**: Razorpay shows `rzp_live_`, webhook secret "yes". While live payments are still OFF it warns that checkout is blocked. That is expected.

## Switch on and test

- [ ] 6. Set `ENABLE_LIVE_PAYMENTS=true` and redeploy. Payments mode shows **ON** and no warnings. (Stripe test keys, if still set, will raise a warning: remove them or use live ones.)
- [ ] 7. Make one ₹1 live payment:
  1. In Admin, under **Promotional coupons**, create a coupon with a hard-to-guess code, type **Fixed (paise)**, value `10000000` and **Max uses 1**. A charge never goes below ₹1, so this makes any plan cost exactly ₹1. Anyone who knows the code can use it until it is redeemed, so do this right before paying.
  2. Sign in with a fresh, non-admin Free account, choose a paid plan with Razorpay, apply the coupon and check the total is ₹1 before you pay.
  3. There is no screen to delete or switch off a coupon. Max uses 1 closes it after your payment. If you abandon the test, the coupon stays usable, so finish the payment.
- [ ] 8. Confirm all three:
  - the invoice appears in that account's Billing page, with your GSTIN and legal name;
  - the Razorpay dashboard shows the webhook delivered with a 200 response;
  - Admin, **Razorpay reconciliation**, **Run now** shows the payment as matched with no mismatch rows.
- [ ] 9. Refund the ₹1 in full from the Razorpay dashboard.
- [ ] 10. Confirm the invoice shows a credit note, its status is refunded, and the account is back on Free.

The reconciliation report covers the last 48 hours and changes nothing. Just after switching, test-mode invoices from those hours show as "invoice, no capture" (`not_found`) because the live keys cannot see them. A payment made seconds ago can briefly show as "captured, no invoice".

## Roll back

Set `ENABLE_LIVE_PAYMENTS=false` and redeploy. Live Razorpay keys are then blocked at checkout and no new live orders are created. To keep a test checkout working, put the `rzp_test_` keys and test webhook secret back.

Rolling back does not refund anyone. Refund affected payments in the Razorpay dashboard. Keep the live webhook secret in place until those refunds have been delivered, or their credit notes will not be recorded and you will need to check them by hand.
