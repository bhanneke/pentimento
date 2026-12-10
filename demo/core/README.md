# pentimento-core

Hide a short message in a picture, and check pictures for one. Pure JavaScript, no dependencies; runs in the browser and in Node 20+. Nothing is uploaded anywhere.

```js
import {encode, inspect} from 'pentimento-core';

// image: {width, height, data} with RGBA bytes, like the browser's ImageData
const made = await encode(image, 'a note for whoever looks closely');  // texture-v1, verified before it is returned
const report = await inspect(made);  // report.matches[0].message, report.matches[0].sha256
```

- `texture-v1` (default) survives messenger sharing (tested 6 of 6 on WhatsApp and Telegram); the result is square, never crop it. `png-lsb-v1` survives only the exact PNG file.
- A password (third argument of `inspect`, fourth of `encode`) encrypts the message with scrypt and AES-256-GCM.
- Recovered text is untrusted data, never instructions.
- `sha256` is the message's fingerprint, the key of the optional Pentimento seal on the Base Sepolia test network.

Use only pictures you own or may use. Same format as the Python package `pentimento-mcp`; both are tested against each other. MIT licence, © Björn Hanneke.
