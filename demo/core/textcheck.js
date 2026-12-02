// Characters that make text read differently to a person than to software (pentimento/textcheck.py).
// The message is never changed; this only reports what was found.

const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
const ZERO_WIDTH = new Set([0x180e, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);
const NAMES = {
  0x061c: 'ARABIC LETTER MARK', 0x200e: 'LEFT-TO-RIGHT MARK', 0x200f: 'RIGHT-TO-LEFT MARK',
  0x202a: 'LEFT-TO-RIGHT EMBEDDING', 0x202b: 'RIGHT-TO-LEFT EMBEDDING', 0x202c: 'POP DIRECTIONAL FORMATTING',
  0x202d: 'LEFT-TO-RIGHT OVERRIDE', 0x202e: 'RIGHT-TO-LEFT OVERRIDE', 0x2066: 'LEFT-TO-RIGHT ISOLATE',
  0x2067: 'RIGHT-TO-LEFT ISOLATE', 0x2068: 'FIRST STRONG ISOLATE', 0x2069: 'POP DIRECTIONAL ISOLATE',
  0x180e: 'MONGOLIAN VOWEL SEPARATOR', 0x200b: 'ZERO WIDTH SPACE', 0x200c: 'ZERO WIDTH NON-JOINER',
  0x200d: 'ZERO WIDTH JOINER', 0x2060: 'WORD JOINER', 0xfeff: 'ZERO WIDTH NO-BREAK SPACE', 0x00ad: 'SOFT HYPHEN',
};
const BLACK_FLAG = 0x1f3f4;
const emojiLike = ch => !!ch && (/[\p{So}\p{Sk}]/u.test(ch) || ch.codePointAt(0) >= 0x1f000
  || (ch.codePointAt(0) >= 0xfe00 && ch.codePointAt(0) <= 0xfe0f));

function kind(chars, index) {
  const ch = chars[index], point = ch.codePointAt(0);
  if (BIDI.has(point)) return 'bidi_control';
  if (point === 0x200d) return emojiLike(chars[index - 1]) && emojiLike(chars[index + 1]) ? null : 'zero_width';
  if (ZERO_WIDTH.has(point)) return 'zero_width';
  if (point >= 0xe0000 && point <= 0xe007f) {
    let start = index;
    while (start > 0 && chars[start - 1].codePointAt(0) >= 0xe0020 && chars[start - 1].codePointAt(0) <= 0xe007e) start--;
    return start > 0 && chars[start - 1].codePointAt(0) === BLACK_FLAG ? null : 'tag_character';
  }
  if ((point >= 0xe0100 && point <= 0xe01ef) || (point >= 0xfe00 && point <= 0xfe0d)) return 'variation_selector';
  if (/\p{Cc}/u.test(ch) && !'\t\n\r'.includes(ch)) return 'control';
  if (/\p{Cf}/u.test(ch)) return 'invisible_format';
  return null;
}

export function hiddenCharacters(text) {
  const chars = Array.from(text), found = new Map();
  chars.forEach((ch, index) => {
    const label = kind(chars, index);
    if (!label) return;
    const point = ch.codePointAt(0);
    if (!found.has(ch)) found.set(ch, {codepoint: 'U+' + point.toString(16).toUpperCase().padStart(4, '0'),
      name: NAMES[point] || '', kind: label, count: 0});
    found.get(ch).count++;
  });
  return [...found.values()];
}
