/** Replaces every character `matches` accepts, one code point at a time. */
export function replaceChars(
  text: string,
  replacement: string,
  matches: (code: number, char: string) => boolean,
): string {
  return Array.from(text, (char) =>
    matches(char.codePointAt(0)!, char) ? replacement : char,
  ).join('');
}

/** U+0000 to U+001F. */
export const isControl = (code: number) => code <= 0x1f;
/** Control characters other than tab and newline (carriage returns included). */
export const isNonTextControl = (code: number) => isControl(code) && code !== 9 && code !== 10;
/** Control characters and DEL. */
export const isControlOrDelete = (code: number) => isControl(code) || code === 0x7f;
/** Unsafe in an uploaded file's name: a path separator or a control character. */
export const isUnsafeInUploadName = (code: number, char: string) =>
  isControl(code) || char === '/' || char === '\\';
/** Unsafe in a stored document's title on any common file system. */
export const isUnsafeInFileName = (code: number, char: string) =>
  isControl(code) || '<>:"/\\|?*'.includes(char);
