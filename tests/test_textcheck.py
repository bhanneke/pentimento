import io
import unittest
import numpy as np
from PIL import Image
from pentimento import codecs as c
from pentimento.textcheck import hidden_characters


def kinds(text):
    return {entry['codepoint']: entry['kind'] for entry in hidden_characters(text)}


class HiddenCharacterTests(unittest.TestCase):
    def test_ordinary_text_and_emoji_are_not_flagged(self):
        ordinary = ('  Exact words, café́, π and 星.\r\n\tA second line.\n'
                    '❤️ 👍🏽 👨‍👩‍👧 🏴\U000E0067\U000E0062\U000E0065\U000E006E\U000E0067\U000E007F')
        self.assertEqual(hidden_characters(ordinary), [])

    def test_misleading_characters_are_reported_with_counts(self):
        text = ('pay ‮evil‬ now​​'
                'hi\U000E0049\U000E0067\U000E006E'  # "Ign..." smuggled as tag characters
                'x\U000E0101 \x1b[2J \x9b soft­hyphen a‍b')
        found = {e['codepoint']: e for e in hidden_characters(text)}
        self.assertEqual(found['U+202E']['kind'], 'bidi_control')
        self.assertEqual(found['U+202E']['name'], 'RIGHT-TO-LEFT OVERRIDE')
        self.assertEqual(found['U+200B']['count'], 2)
        self.assertEqual(found['U+E0049']['kind'], 'tag_character')
        self.assertEqual(found['U+E0101']['kind'], 'variation_selector')
        self.assertEqual(found['U+001B']['kind'], 'control')
        self.assertEqual(found['U+009B']['kind'], 'control')
        self.assertEqual(found['U+00AD']['kind'], 'invisible_format')
        self.assertEqual(found['U+200D']['kind'], 'zero_width')  # joiner between letters, not emoji

    def test_decoded_message_is_unchanged_and_annotated(self):
        buf = io.BytesIO()
        Image.fromarray(np.full((96, 96, 3), 120, np.uint8)).save(buf, format='PNG')
        message = 'read me‮ txt.exe​\n'
        encoded, _ = c.encode_image(buf.getvalue(), message, 'png-lsb-v1')
        match = c.inspect_image(encoded)['matches'][0]
        self.assertEqual(match['message'], message)
        self.assertEqual({e['codepoint'] for e in match['hidden_characters']}, {'U+202E', 'U+200B'})
        clean, _ = c.encode_image(buf.getvalue(), 'plain\n', 'png-lsb-v1')
        self.assertEqual(c.inspect_image(clean)['matches'][0]['hidden_characters'], [])


if __name__ == '__main__':
    unittest.main()
