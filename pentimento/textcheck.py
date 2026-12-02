"""Find characters that make text look different to a person than to software.

Decoded messages are never changed; callers get a list of what was found.
"""
import unicodedata

BIDI = {0x061C, 0x200E, 0x200F, *range(0x202A, 0x202F), *range(0x2066, 0x206A)}
ZERO_WIDTH = {0x180E, 0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF}
ALLOWED_CONTROLS = {'\t', '\n', '\r'}
BLACK_FLAG = 0x1F3F4  # England/Scotland/Wales flags are BLACK FLAG + tag letters + CANCEL TAG


def _emoji_like(char):
    return bool(char) and (unicodedata.category(char) in ('So', 'Sk') or ord(char) >= 0x1F000
                           or 0xFE00 <= ord(char) <= 0xFE0F)


def kind(text, index):
    """Classify text[index], or return None when it is ordinary or used as emoji intended."""
    char = text[index]
    point = ord(char)
    if point in BIDI:
        return 'bidi_control'
    if point == 0x200D:  # zero-width joiner is how family/profession emoji are built
        before, after = text[index - 1:index], text[index + 1:index + 2]
        return None if _emoji_like(before) and _emoji_like(after) else 'zero_width'
    if point in ZERO_WIDTH:
        return 'zero_width'
    if 0xE0000 <= point <= 0xE007F:
        start = index
        while start > 0 and 0xE0020 <= ord(text[start - 1]) <= 0xE007E:
            start -= 1
        in_flag = start > 0 and ord(text[start - 1]) == BLACK_FLAG
        return None if in_flag else 'tag_character'
    if 0xE0100 <= point <= 0xE01EF or 0xFE00 <= point <= 0xFE0D:
        return 'variation_selector'  # FE0E/FE0F are ordinary text/emoji presentation selectors
    category = unicodedata.category(char)
    if category == 'Cc' and char not in ALLOWED_CONTROLS:
        return 'control'
    if category == 'Cf':
        return 'invisible_format'
    return None


def hidden_characters(text):
    found = {}
    for index, char in enumerate(text):
        label = kind(text, index)
        if label:
            entry = found.setdefault(char, {'codepoint': f'U+{ord(char):04X}',
                                            'name': unicodedata.name(char, 'unnamed'),
                                            'kind': label, 'count': 0})
            entry['count'] += 1
    return list(found.values())
