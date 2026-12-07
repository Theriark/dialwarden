# Third-party licences

`pnpm run licence:audit` (CI job "2 - dependency audit and licence audit") reads
this file. Every installed package, runtime and development, must carry a
licence on the allow-list below, or appear in the reviewed exceptions. SPDX
expressions are evaluated: `A OR B` needs one allowed side, `A AND B` needs
both, `A WITH exception` needs `A`. A package without a recognised licence
fails.

`pnpm run notices` writes `THIRD_PARTY_NOTICES` for the production packages at
build time (Dockerfile build stage); the image ships it as
`/app/THIRD_PARTY_NOTICES`. It is not committed.

## Allowed licences

- `MIT`
- `Apache-2.0`
- `ISC`
- `BSD-2-Clause`
- `BSD-3-Clause`
- `0BSD`
- `CC0-1.0`
- `BlueOak-1.0.0`
- `OFL-1.1` (fonts)

## Reviewed exceptions

Scope `dev`: allowed only while the package is not a production dependency; the
audit fails if it reaches the image. Scope `all`: allowed in the image too, and
needs Legal's agreement in the pull request. Add a row only with a reason.

| Package | Licence | Scope | Reason |
| --- | --- | --- | --- |
| `argparse` | `Python-2.0` | dev | YAML parser dependency of the linter (eslint, @eslint/eslintrc, js-yaml); never in the image |
| `lightningcss` | `MPL-2.0` | dev | CSS compiler that Tailwind CSS v4 (@tailwindcss/vite) runs while apps/web builds; only its CSS output ships, never the package |
| `lightningcss-linux-x64-gnu` | `MPL-2.0` | dev | Platform binary of lightningcss (see above); build tool only |
| `lightningcss-linux-x64-musl` | `MPL-2.0` | dev | Platform binary of lightningcss (see above); build tool only |
| `lightningcss-linux-arm64-gnu` | `MPL-2.0` | dev | Platform binary of lightningcss (see above); build tool only |
| `lightningcss-linux-arm64-musl` | `MPL-2.0` | dev | Platform binary of lightningcss (see above); build tool only |
| `lightningcss-darwin-arm64` | `MPL-2.0` | dev | Platform binary of lightningcss (see above); local builds only |
| `caniuse-lite` | `CC-BY-4.0` | dev | Browser support data read by browserslist during the apps/web build (@vitejs/plugin-react, Babel); the data does not ship |
| `@csstools/color-helpers` | `MIT-0` | dev | Colour helpers of jsdom's CSS parser (cssstyle), used by the apps/web unit tests only |
| `isbot` | `Unlicense` | all | Dependency of @tanstack/react-router, the apps/web router, used only by its server-side rendering entry that apps/web does not import, so it is not expected in the built bundle; Unlicense is a public-domain dedication with no conditions. Pending Legal's agreement on the pull request (THE-2121) |
| `nodemailer` | `MIT-0` | all | The SMTP e-mail notification channel (dev-work-plan P9-B); MIT-0 grants the MIT rights without the attribution condition, and the package has no runtime dependencies. Pending Legal's agreement on the pull request (THE-2812) |
| `tweetnacl` | `Unlicense` | all | Dependency of bcrypt-pbkdf, which ssh2 (the SFTP connector, dev-work-plan P4-A) requires to read passphrase-protected OpenSSH keys; the instance key Dialwarden makes has no passphrase, but ssh2 always loads the package. Unlicense is a public-domain dedication with no conditions (as for isbot). Agreed by Legal (THE-2389) |

## How to change this list

A new licence on the allow-list, or an exception with scope `all`, needs Legal's
review (legal-input-1, section 1, third-party components). Copyleft licences
(GPL, LGPL, AGPL, MPL) are not allowed in the application code.

## Bundled data

### Common-password list (apps/server/data/common-passwords.txt)

Derived from `Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt` in SecLists (https://github.com/danielmiessler/SecLists), commit c205c36a445bff37f8e58a9ec829105cd4975c58. The original data comes from Mark Burnett's "Ten Million Passwords" dataset (xato.net, 2015). Modified by Theriark: kept only entries of 12 or more characters, lower-cased, duplicates removed, and entries that could contain personal data (emails, user:password pairs, long number runs) removed. Used only to reject weak passwords offline.

The file is built by `node apps/server/data/build-common-passwords.mjs 1m <source file>` (it checks the source file's SHA-256 first, and fails if an e-mail address or user:password pair is left), ships in the image as `/app/data/common-passwords.txt` (the generated `THIRD_PARTY_NOTICES` carries this section's source paragraph and the full MIT text below, `tools/notices`), and the server refuses to start when its SHA-256 differs from the one in `apps/server/src/auth/common-passwords.ts`.

SecLists is licensed under the MIT License:

MIT License

Copyright (c) 2018 Daniel Miessler

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
