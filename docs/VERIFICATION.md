# Verification notes

## v0.1.2 scanner and creator polish

Private local verification on 2026-10-27:

- 24 Python tests pass, including optional metadata retention, portrait EXIF orientation, metadata exclusions, and exact message-file uploads with LF, CRLF, bare CR, Unicode, combining characters, BOM and trailing spaces. Public and password-protected recovery both pass. Six Node frontend state tests pass, including actual multipart serialization of the UTF-8 file part.
- Actual in-app-browser checks passed for an unencoded negative image, public and encrypted creation, all-format output rechecking, missing/wrong/correct passwords, output preview and PNG download. The downloaded protected PNG was independently decoded and compared to the original 60-byte text. No browser warning/error logs were observed during the completed flow.
- Browser testing found and fixed an issue that HTTP/CLI tests did not expose: multipart text fields normalized LF to CRLF. The browser now uploads the message as an exact UTF-8 file part, `message_utf8`; the API retains `message` for existing clients. Before the fix, the test's two LF bytes became CRLF pairs. After the fix, browser-entered and recovered text match exactly.
- The prior independent Claude v0.1.1 retest passed all steps with no code changes. A new live SDK experiment sent 12 simultaneous maximum-pixel negative images per MCP transport: eight completed and four returned readable queue-full errors, then follow-up scans succeeded. Token-protected HTTP/MCP and a protected-text round-trip also passed. The stdio process reported 0.1.1; the isolated HTTP process reported a temporary development version 0.2.0. Inspection and queue code was unchanged by this build, whose final version is 0.1.2. Original logs retain the actual version strings.

The actual 30-second MCP wait timeout was not reached: both live bursts drained in under 15 seconds. Hosted/TLS/OAuth and social-platform round-trips remain untested. Crop recovery remains unsupported. The active app has no camera or dictation controls; that draft is retained only in ignored local runtime files, following the user's choice to prioritize the scanner/creator.

Private evidence: `runtime/v0.1.2-unittest.log`, `runtime/ui-0.1.2/`, `runtime/reliability-2026-10-27/`, and the original Claude retest. These are not bundled or published. No repository push, deployment or license change was made.

## v0.1.1 agent reliability fixes

Local verification on 2026-10-26 after the independent Claude report:

- 18 automated tests pass. Added checks cover five parallel calls on both MCP tool sets, the two-worker bound, queue saturation/timeouts and release of capacity after errors, actionable tool-error text, local tool discovery, and the empty-message HTTP response. HTTP saturation still returns 429 with a retry hint.
- Live Python MCP SDK clients in legacy-protocol mode inspected the five original fixtures concurrently through stdio and Streamable HTTP. Both batches returned the expected statuses with all four decoder attempts and exact bytes for public messages: 5/5 passed in 3.34 s and 5/5 in 3.20 s respectively on the development Mac. These times are observations, not service guarantees.
- Live missing-file and unknown-handle calls returned readable `file_unavailable` and `invalid_image_id` errors. The live API returned the intended 422 message for empty text. The localhost app was restarted on v0.1.1.
- This post-fix transport verification used SDK clients, not a new Claude conversation. A focused independent Claude retest is provided in `CLAUDE-RETEST-0.1.1.md`. The original Claude report remains unchanged under ignored `runtime/`.

Neither image codec nor its payload format changed. Crop tolerance, hosted/token-mode behavior, social-platform round-trips and the original interactive UI gaps are not established by these fixes. In particular, the independent report's 512px success is specific to its tested artwork/message combinations.

## v0.1.0 baseline

Local verification on 2026-10-26, Python 3.12:

- The automated suite passed 13 tests: exact UTF-8 message recovery, both new carriers, public/encrypted operation, missing/wrong password results, randomized encrypted output, Reed–Solomon recovery/rejection, image and capacity limits, an unencoded negative control, HTTP upload/check/create, temporary handle expiry, and MCP structured output/root confinement.
- A live Streamable HTTP MCP client uploaded an existing 1024px sky JPEG through `/v1/images`, discovered the tools, called `inspect_image` without a method hint, and recovered the 570-byte legacy AWT2 message. The handle was then deleted.
- The automatic four-format scanner recovered the same exact 570-byte payload from all six existing AWT2 city/sky/field files (2048px PNG and 1024px JPEG for each), and all three 1024px legacy constellation JPEGs. Recovered SHA-256 was checked against the original payload. These user artwork fixtures are not bundled in the public repository.

These checks establish compatibility for those specific files, not general resistance to image edits. The new texture packet has different capacity/repetition from the legacy packet. A previous legacy robustness test does not establish equivalent performance for the new carrier. No blind LLM discovery study or live social-platform survivability study has been performed for this app.

For an independent test: create an image with a new message, move only that image to a clean checkout of this repository, and run `python -m pentimento check received.png`. The decoder never accepts an expected-answer argument. Repeat with an unencoded image, a wrong password, and the actual file downloaded after sharing.
