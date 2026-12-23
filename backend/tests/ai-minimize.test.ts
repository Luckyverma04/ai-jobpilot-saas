import { describe, expect, it } from 'vitest';
import { minimizeMessages, minimizeText, safeErrorText } from '../src/modules/ai/minimize.js';

describe('redaction', () => {
  it.each([
    ['reach me at priya.r+jobs@mail.example.co.in today', 'reach me at [email] today'],
    ['call +91 98765 43210.', 'call [phone].'],
    ['call +91-9876543210', 'call [phone]'],
    ['mobile: 9876543210', 'mobile: [phone]'],
    ['mobile 98765-43210', 'mobile [phone]'],
    ['US +1 (415) 555-2671', 'US [phone]'],
    ['office 415-555-2671', 'office [phone]'],
    ['landline 080-23456789', 'landline [phone]'],
    ['see https://priya.dev/about?x=1, then', 'see [link], then'],
    ['see www.priya.dev and linkedin.com/in/priya-r', 'see [link] and [link]'],
    ['code at github.com/priya/repo.', 'code at [link].'],
    ['Bengaluru 560034', 'Bengaluru [pin]'],
    ['Aadhaar 1234 5678 9012 and 123456789012', 'Aadhaar [id] and [id]'],
    ['PAN ABCDE1234F', 'PAN [id]'],
  ])('%s', (input, expected) => expect(minimizeText(input)).toBe(expected));

  it('redacts the name and each long name part, whole words only', () => {
    const context = { fullName: 'Priya Al Raman' };
    expect(minimizeText('PRIYA AL RAMAN wrote this', context)).toBe('the candidate wrote this');
    expect(minimizeText("Raman's team; priya led it", context)).toBe(
      "the candidate's team; the candidate led it",
    );
    // Short parts and substrings are left alone.
    expect(minimizeText('Also used Ramanujan and Al', context)).toBe('Also used Ramanujan and Al');
  });
});

describe('no false positives', () => {
  it.each([
    'Acme, 2019–2023',
    'Acme, 2019 - 2023',
    '2019 2020 2021',
    'from 2019-01-15 to 2023-06-30',
    'CTC 1200000 per annum',
    'CTC ₹12,00,000',
    'salary 850000',
    'Expected ₹ 650000',
    'INR 1500000-2000000',
    'served 250000 users',
    'improved throughput by 45% and 99.95% uptime',
    'upgraded to v18.2 then v18.2.1',
    'handled 100000 requests',
    'migration 20261214105910_init',
    'id 550e8400-e29b-41d4-a716-446655440000',
    'Node.js, C++, ASP.NET',
    'budget 5000000000 rows',
  ])('%s', (input) => expect(minimizeText(input)).toBe(input));
});

it('keeps JSON payloads valid and numbers untouched, and leaves instructions unnamed', () => {
  const [system, user] = minimizeMessages(
    [
      { role: 'system', content: 'You will return JSON.' },
      {
        role: 'user',
        content: JSON.stringify({ note: 'Will\nwill@example.org', salary: 560034 }),
      },
    ],
    { fullName: 'Will Turner' },
  );
  expect(system!.content).toBe('You will return JSON.');
  expect(JSON.parse(user!.content)).toEqual({ note: 'the candidate\n[email]', salary: 560034 });
});

it('bounds and cleans diagnostic text', () => {
  const text = safeErrorText('priya@example.org ' + 'x'.repeat(500));
  expect(text.startsWith('[email] ')).toBe(true);
  expect(text.length).toBe(300);
});
