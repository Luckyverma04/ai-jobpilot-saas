import type { Frame, Page } from 'playwright';
import { AtsPlatformHandler as Platform } from '@jobpilot/shared';
export class Pause extends Error {}
export type FileData = { name: string; mimeType: string; buffer: Buffer };
export type FormDataSet = {
  fields: Record<string, string>;
  answers: { question: string; answer: string }[];
  resume?: FileData;
};
const clean = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
export async function check(page: Page) {
  for (const frame of page.frames()) {
    if (
      /captcha|turnstile|cf-challenge|challenges.cloudflare/i.test(frame.url()) ||
      (await frame
        .locator(
          'iframe[src*="captcha" i],iframe[src*="turnstile" i],[class*="captcha" i],[id*="captcha" i],.cf-turnstile,#cf-challenge-running,[data-sitekey],input[type=password],input[autocomplete="one-time-code"],iframe[title*="captcha" i],[id*="turnstile" i],[class*="cf-challenge" i]',
        )
        .count())
    )
      throw new Pause('CAPTCHA, verification or login required.');
    if (
      await frame
        .getByText(
          /^(?:sign in to apply|log in to apply|login required|verify you are human|two.factor authentication|enter verification code|sign in|log in|just a moment)[.!… ]*$/i,
        )
        .first()
        .isVisible()
    )
      throw new Pause('Login or verification required.');
  }
}
// Exclude unrelated site-search forms. Never select between two candidate application forms.
export const applicationForms = (frame: Frame) =>
  frame.locator('form:visible:not([role="search"])').filter({
    has: frame.locator(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="search"]),textarea,select',
    ),
  });
export class GenericFormAdapter {
  platform: Platform = Platform.GENERIC_EXTERNAL;
  aliases: Record<string, string> = {
    name: 'name',
    'full name': 'name',
    'first name': 'first',
    firstname: 'first',
    'last name': 'last',
    lastname: 'last',
    email: 'email',
    'email address': 'email',
    phone: 'phone',
    'phone number': 'phone',
    mobile: 'phone',
    resume: 'resume',
    'resume cv': 'resume',
    cv: 'resume',
    'upload resume': 'resume',
    'cover letter': 'cover',
    'cover letter text': 'cover',
    linkedin: 'linkedin',
    'linkedin profile': 'linkedin',
    'linkedin url': 'linkedin',
    github: 'github',
    'github url': 'github',
    portfolio: 'portfolio',
    'portfolio url': 'portfolio',
    website: 'portfolio',
    'current company': 'company',
  };
  async fill(page: Page, frame: Frame, data: FormDataSet) {
    const form = applicationForms(frame);
    if ((await form.count()) !== 1)
      throw new Pause('A single application form could not be identified.');
    const controls = form.locator(
      'input:not([type=hidden]):not([type=submit]):not([type=button]),textarea,select,[role=combobox]:not(input):not(select),[contenteditable=true]',
    );
    const n = await controls.count();
    if (!n || n > 100) throw new Pause('Unsupported form layout.');
    const signature: string[] = [];
    let filled = 0;
    for (let i = 0; i < n; i++) {
      await check(page);
      const el = controls.nth(i);
      const info = await el.evaluate((node: HTMLInputElement) => ({
        type: node.type,
        label:
          node.labels?.[0]?.innerText ||
          node.getAttribute('aria-label') ||
          node
            .getAttribute('aria-labelledby')
            ?.split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent)
            .join(' ') ||
          '',
        name: node.name || '',
        id: node.id,
        placeholder: node.placeholder || '',
        required:
          node.required ||
          node.getAttribute('aria-required') === 'true' ||
          /\*|required/i.test(node.labels?.[0]?.innerText ?? ''),
      }));
      const label = clean(info.label.replace(/\(required\)/gi, ''));
      const names = [
        label,
        info.name,
        info.id,
        info.placeholder,
        info.type === 'email' ? 'email' : info.type === 'tel' ? 'phone' : '',
      ]
        .map(clean)
        .filter(Boolean);
      const keys = [...new Set(names.map((k) => this.aliases[k]).filter((k): k is string => !!k))];
      if (keys.length > 1) throw new Pause('Conflicting field labels. Review manually.');
      const k = keys.length === 1 ? keys[0] : undefined;
      const answers = data.answers.filter(
        (a) =>
          a.answer &&
          a.question.trim().toLowerCase() ===
            (info.label || info.placeholder || info.name)
              .replace(/\s*\*\s*$/, '')
              .trim()
              .toLowerCase(),
      );
      const value = k ? data.fields[k] : answers.length === 1 ? answers[0]?.answer : undefined;
      signature.push(JSON.stringify([label, info.name, info.type, info.required, k, value]));
      if ((await el.isDisabled()) || (!(await el.isVisible()) && info.type !== 'file')) {
        if (info.required) throw new Pause('Required field is unavailable.');
        continue;
      }
      if (info.type === 'file' && k === 'resume' && data.resume) {
        await el.setInputFiles(data.resume);
        filled++;
        continue;
      }
      if (info.type === 'file' && k === 'cover' && value) {
        await el.setInputFiles({
          name: 'cover-letter.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from(value),
        });
        filled++;
        continue;
      }
      if (
        value &&
        ['text', 'tel', 'email', 'url', 'number', 'textarea', 'select-one'].includes(info.type)
      ) {
        if (info.type === 'select-one') await el.selectOption({ label: value });
        else await el.fill(value);
        if (info.type !== 'select-one' && (await el.inputValue()) !== value)
          throw new Pause('Field value requires verification.');
        filled++;
        continue;
      }
      if (info.required)
        throw new Pause('Unmapped or ambiguous required field ' + (i + 1) + '. Review manually.');
    }
    await check(page);
    if (
      !filled ||
      (await controls.count()) !== n ||
      (await form.locator(':invalid,[aria-invalid=true]').count())
    )
      throw new Pause('Form incomplete or changed. Review manually.');
    return { signature, filled, form };
  }
}
export class GreenhouseFormAdapter extends GenericFormAdapter {
  override platform = Platform.GREENHOUSE;
  constructor() {
    super();
    Object.assign(this.aliases, {
      'job application first name': 'first',
      'job application last name': 'last',
      'job application email': 'email',
      'job application phone': 'phone',
      'resume text': 'summary',
      'resume file': 'resume',
      'cover letter file': 'cover',
    });
  }
}
export class LeverFormAdapter extends GenericFormAdapter {
  override platform = Platform.LEVER;
  constructor() {
    super();
    Object.assign(this.aliases, {
      org: 'company',
      comments: 'cover',
      'additional information': 'cover',
      'urls linkedin': 'linkedin',
      'urls github': 'github',
      'urls portfolio': 'portfolio',
    });
  }
}
export class AshbyFormAdapter extends GenericFormAdapter {
  override platform = Platform.ASHBY;
  constructor() {
    super();
    Object.assign(this.aliases, {
      'system field name': 'name',
      'system field email': 'email',
      'system field resume': 'resume',
      'system field phone': 'phone',
      'systemfield name': 'name',
      'systemfield email': 'email',
      'systemfield resume': 'resume',
      'systemfield phone': 'phone',
    });
  }
}
export function adapter(host: string) {
  if (host.endsWith('.greenhouse.io')) return new GreenhouseFormAdapter();
  if (host.endsWith('.lever.co')) return new LeverFormAdapter();
  if (host.endsWith('.ashbyhq.com')) return new AshbyFormAdapter();
  return new GenericFormAdapter();
}
