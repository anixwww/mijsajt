const MENTION_NAME_CHAR_RE = /[A-Za-zА-Яа-яІіЇїЄєҐґ0-9_.-]/;

export function countUserMentionsInText(text: string, displayName?: string): number {
  if (!text || !displayName || !displayName.trim()) return 0;
  if (!text.includes('@')) return 0;

  const cleanName = displayName.trim().toLowerCase().replace(/\s+/g, ' ');
  const firstToken = cleanName.split(' ')[0];
  const escapeRegExp = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const variants: string[] = [escapeRegExp(cleanName).replace(/\s+/g, '\\s+')];
  if (firstToken && firstToken.length >= 2 && firstToken !== cleanName) {
    variants.push(escapeRegExp(firstToken));
  }

  const pattern = new RegExp(
    `^@(?:${variants.join('|')})(?![A-Za-zА-Яа-яІіЇїЄєҐґ0-9_.-])`,
    'i'
  );

  let count = 0;
  let idx = text.indexOf('@');
  while (idx !== -1) {
    const prevChar = idx > 0 ? text[idx - 1] : '';
    if (!prevChar || !MENTION_NAME_CHAR_RE.test(prevChar)) {
      const match = pattern.exec(text.slice(idx));
      if (match) {
        count += 1;
        idx = text.indexOf('@', idx + match[0].length);
        continue;
      }
    }
    idx = text.indexOf('@', idx + 1);
  }
  return count;
}

export function doesMessageMentionUser(text: string, displayName?: string): boolean {
  return countUserMentionsInText(text, displayName) > 0;
}
