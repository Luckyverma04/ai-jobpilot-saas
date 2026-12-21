import { chromium, type BrowserContext, type Page } from 'playwright';
import { createHash } from 'node:crypto';
import { destination } from '../job-sources/http.js';
import { adapter, applicationForms, check, Pause, type FormDataSet } from './adapters.js';
import { allowed, guard, greenhouse } from './network.js';
export type Mode = 'FILL_ONLY' | 'REVIEW_BEFORE_SUBMIT' | 'AUTO_SUBMIT' | 'APPROVE_AND_SUBMIT';
export type Outcome = {
  reason: string | null;
  shot?: Buffer;
  review?: string;
  submitted?: boolean;
  uncertain?: boolean;
  code?: string;
};
type Input = {
  url: string;
  data: FormDataSet;
  mode: Mode;
  review?: string;
  beforeClick: () => Promise<void>;
  steps: string[];
};
export const ready = 'Ready for user approval before final submit';
const capture = (page: Page) =>
  page
    .screenshot({ type: 'png', fullPage: true, animations: 'disabled', timeout: 8000 })
    .catch(() => undefined);
export async function execute(input: Input): Promise<Outcome> {
  const { mode, data, steps } = input;
  const { url } = await destination(input.url);
  if (!allowed(url.hostname))
    throw new Pause('External employer host requires ATS_ALLOWED_HOSTS approval.');
  const browser = await chromium
    .launch({
      chromiumSandbox: true,
      headless: true,
      timeout: 15000,
      proxy: { server: 'http://127.0.0.1:1' },
    })
    .catch(() => {
      throw new Pause(
        'Chromium unavailable. Run npx playwright install chromium and check sandbox support.',
      );
    });
  let context: BrowserContext | undefined;
  let page: Page | undefined,
    clicked = false;
  const timeout = setTimeout(() => void browser.close().catch(() => {}), 90000);
  try {
    context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    let submitOrigin = url.origin;
    const nextDocument = await guard(context, url.origin, () => (clicked ? submitOrigin : null));
    page = await context.newPage();
    page.setDefaultTimeout(4500);
    let href = url.href;
    const deadline = Date.now() + 25000;
    for (let hop = 0; ; hop++) {
      if (hop > 4 || Date.now() >= deadline) throw new Pause('Application redirect limit reached.');
      const response = await page.goto(href, {
        waitUntil: 'domcontentloaded',
        timeout: Math.max(1, deadline - Date.now()),
      });
      if (!response?.ok() || new URL(page.url()).origin !== url.origin)
        throw new Pause('Could not verify application destination.');
      const next = nextDocument?.();
      if (!next) break;
      href = next;
    }
    steps.push('Opened verified HTTPS destination.');
    const until = Date.now() + 8000;
    const frames = [];
    do {
      await check(page);
      for (const candidate of page.frames()) {
        if (!candidate.isDetached() && (await applicationForms(candidate).count()))
          frames.push(candidate);
      }
      if (frames.length) break;
      await page.waitForTimeout(200);
    } while (Date.now() < until);
    const frame = frames[0];
    if (
      frames.length !== 1 ||
      !frame ||
      !(new URL(frame.url()).origin === url.origin || greenhouse(new URL(frame.url()).hostname))
    )
      throw new Pause('Application form unavailable or ambiguous.');
    const target = new URL(frame.url());
    submitOrigin = target.origin;
    const handler = adapter(target.hostname);
    const { form, signature, filled } = await handler.fill(page, frame, data);
    steps.push(handler.platform + ' filled ' + filled + ' fields.');
    const shot = await capture(page);
    if (!shot) throw new Pause('Verification screenshot unavailable.');
    if (mode === 'FILL_ONLY') return { shot, reason: 'Fill only complete. No submission made.' };
    const button = form.getByRole('button', {
      name: /^(?:submit(?: my)?(?: application)?|apply(?: for this job)?|send application)$/i,
    });
    if ((await button.count()) !== 1 || !(await button.isEnabled()) || !(await button.isVisible()))
      throw new Pause('Submit control requires manual review.');
    const fingerprint = async () =>
      createHash('sha256')
        .update(
          JSON.stringify([
            page!.url(),
            frame.url(),
            signature,
            await form.innerText(),
            await form.getAttribute('action'),
            await form
              .locator('input:not([type=hidden]),textarea,select')
              .evaluateAll((nodes) =>
                nodes.map((node) => [
                  (node as HTMLInputElement).value,
                  (node as HTMLInputElement).checked,
                ]),
              ),
            data.resume?.buffer.toString('base64'),
          ]),
        )
        .digest('hex');
    const review = await fingerprint();
    if (mode === 'REVIEW_BEFORE_SUBMIT') return { shot, reason: ready, review };
    if (mode === 'APPROVE_AND_SUBMIT' && input.review !== review)
      throw new Pause('The reviewed form changed. Review again.');
    if ((await form.getAttribute('method'))?.toLowerCase() === 'get')
      throw new Pause('Unsupported submission method.');
    const confirmation =
      /thank you for applying|application (?:has been )?(?:submitted|received)|we.ve received your application/i;
    if (confirmation.test(await frame.locator('body').innerText()))
      throw new Pause('Existing confirmation detected.');
    await input.beforeClick();
    await check(page);
    if ((await fingerprint()) !== review) throw new Pause('Form changed before submission.');
    clicked = true;
    await button.click({ noWaitAfter: true });
    await frame
      .getByText(confirmation)
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => {});
    await check(page);
    const text = await frame.locator('body').innerText();
    if (!confirmation.test(text) || (await form.isVisible()))
      throw new Pause('Submission unconfirmed. Verify directly before retrying.');
    const code = text.match(/confirmation (?:code|number)[:# ]+([a-z0-9-]{3,64})/i)?.[1];
    return { submitted: true, reason: null, shot: (await capture(page)) ?? shot, code };
  } catch (e) {
    return {
      reason:
        e instanceof Pause
          ? e.message
          : clicked
            ? 'Submission unconfirmed. Verify manually.'
            : 'Browser stopped. Review the form manually.',
      uncertain: clicked,
      shot: page ? await capture(page) : undefined,
    };
  } finally {
    await context?.close().catch(() => {});
    await browser.close().catch(() => {});
    clearTimeout(timeout);
  }
}
