/** The code-point helpers must treat input exactly as the regular expressions they replaced. */
import { expect, it } from 'vitest';
import { sanitizeUntrustedText } from '../src/modules/agent/tools.js';
import {
  cleanKnowledgeText,
  sanitizeKnowledgeFilename,
} from '../src/modules/interview/retrieval.js';
import {
  isControl,
  isControlOrDelete,
  isNonTextControl,
  isUnsafeInFileName,
  isUnsafeInUploadName,
  replaceChars,
} from '../src/utils/controlChars.js';

// Every single code unit, so lone surrogates are included, then pairs and combined sequences.
const every =
  Array.from({ length: 0x10000 }, (_, code) => 'a' + String.fromCharCode(code)).join('') +
  ' 😀\u{10000}\u{10ffff} e\u0301 \r\n\t';

it.each([
  ['isControl', isControl, /[\u0000-\u001f]/g],
  ['isNonTextControl', isNonTextControl, /[\u0000-\u0008\u000b-\u001f]/g],
  ['isControlOrDelete', isControlOrDelete, /[\u0000-\u001f\u007f]/g],
  ['isUnsafeInUploadName', isUnsafeInUploadName, /[\x00-\x1f/\\]/g],
  ['isUnsafeInFileName', isUnsafeInFileName, /[<>:"/\\|?*\x00-\x1f]/g],
])('%s replaces exactly what its expression did', (_name, matches, expression) => {
  expect(replaceChars(every, '_', matches)).toBe(every.replace(expression, '_'));
});

const hostile = 'one\u0000two\u0007\u0008\tthree\n\u000bfour\u001f\u007f\r\nfive\r😀';

it('cleans untrusted agent text as before', () => {
  expect(sanitizeUntrustedText(hostile)).toBe('one two three four five 😀');
});

it('keeps tabs and newlines in knowledge text and blanks other controls', () => {
  expect(cleanKnowledgeText(hostile)).toBe('one two three\n four \u007f\nfive\n😀');
});

it('replaces control and reserved characters in a knowledge file name', () => {
  expect(sanitizeKnowledgeFilename('no\u0001te<s>:"|?*\u001f.txt')).toBe('no_te_s______\u005f.txt');
});
