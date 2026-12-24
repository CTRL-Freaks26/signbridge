# Recorded signs

One JSON file per sign: `asl/<word>.json` or `usl/<word>.json`. Phrases use hyphens (`thank-you.json`).

1. Open the app at `#record`, record the sign, check it on the avatar and press **Download**.
   For many signs, use **Record the list** (about 400 everyday words, in groups) and then **Download all**.
2. Run `pnpm add-signs <downloaded file>`. It puts every sign in the folder of its language.
   Nothing else needs changing.

Files hold movement points only, no video. Before adding one, get the signer's written permission to
publish their movement under this repository's licence, and have a fluent signer of that language
check it on the avatar.
