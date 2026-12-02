"""Command-line encoding and automatic inspection, without a running server."""
import argparse
import getpass
import json
import os
from pathlib import Path
from . import access
from .codecs import MAX_UPLOAD, encode_image, inspect_image


def manage_tokens(parser, args):
    if not args.file:
        parser.exit(2, 'Set --file or WATERMARK_TOKENS_FILE.\n')
    try:
        if args.action == 'list':
            for name, entry in sorted(access.read_tokens(args.file).items()):
                print(f"{name}\t{entry.get('per_minute')}/min\tcreated {entry.get('created')}")
        elif not args.name:
            parser.exit(2, f'token {args.action} needs a name.\n')
        elif args.action == 'add':
            token = access.add_token(args.file, args.name, args.per_minute)
            print(f'Guest token for {args.name} (shown once; only its hash is stored):\n{token}')
        else:
            access.revoke_token(args.file, args.name)
            print(f'Revoked {args.name}; running servers stop accepting it on the next request.')
    except (ValueError, OSError) as exc:
        parser.exit(2, f'{exc}\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    check = commands.add_parser('check', help='Try all supported decoders.')
    check.add_argument('image', type=Path)
    check.add_argument('--password', action='store_true', help='Prompt for a message password.')
    encode = commands.add_parser('encode', help='Write and verify a watermarked PNG.')
    encode.add_argument('image', type=Path)
    encode.add_argument('--message-file', type=Path, required=True)
    encode.add_argument('--output', type=Path, required=True)
    encode.add_argument('--method', choices=['texture-v1', 'png-lsb-v1'], default='texture-v1')
    encode.add_argument('--password', action='store_true', help='Prompt to encrypt the message.')
    encode.add_argument('--square', choices=['pad', 'crop'], default='pad',
                        help='Subtle texture needs a square: pad keeps the whole picture, crop keeps the centre.')
    encode.add_argument('--keep-photo-metadata', action='store_true',
                        help='Keep allowlisted camera/date EXIF. Location, identifiers and comments are excluded.')
    token = commands.add_parser('token', help='Manage revocable guest access tokens.')
    token.add_argument('action', choices=['add', 'list', 'revoke'])
    token.add_argument('name', nargs='?')
    token.add_argument('--file', type=Path, default=os.getenv('WATERMARK_TOKENS_FILE'),
                       help='Token file (default: $WATERMARK_TOKENS_FILE).')
    token.add_argument('--per-minute', type=int, default=access.DEFAULT_PER_MINUTE)
    args = parser.parse_args()
    if args.command == 'token':
        return manage_tokens(parser, args)
    try:
        password = getpass.getpass('Message password: ') if args.password else None
        with args.image.open('rb') as handle:
            data = handle.read(MAX_UPLOAD + 1)
        if args.command == 'check':
            report = inspect_image(data, password)
        else:
            # Decode bytes directly to preserve CRLF, spaces and trailing newlines.
            message = args.message_file.read_bytes().decode('utf-8')
            encoded, report = encode_image(data, message, args.method, password,
                                           preserve_metadata=args.keep_photo_metadata, square=args.square)
            with args.output.open('xb') as handle:
                handle.write(encoded)
        print(json.dumps(report, ensure_ascii=False, indent=2))
    except (ValueError, OSError) as exc:
        parser.exit(2, f'{exc}\n')


if __name__ == '__main__':
    main()
