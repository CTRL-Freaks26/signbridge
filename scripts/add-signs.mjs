/**
 * Adds signs downloaded from the recorder to the app: `pnpm add-signs <file.json> [more files]`.
 * Takes single signs and "Download all" files, and writes src/signs/<language>/<word>.json.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const target = join(dirname(fileURLToPath(import.meta.url)), "../src/signs");
const files = process.argv.slice(2);
if (!files.length) {
  console.error("Usage: pnpm add-signs <file.json> [more files]");
  process.exit(1);
}
let failed = false;
for (const file of files) {
  let signs;
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    signs = Array.isArray(data.signs) ? data.signs : [data];
  } catch (err) {
    console.error(`${file}: ${err.message}`);
    failed = true;
    continue;
  }
  for (const sign of signs) {
    // The same rule as signKey() in signLibrary.ts, which also keeps the name safe as a file name.
    const name = String(sign?.word ?? "")
      .toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim().replace(/ /g, "-");
    if (sign?.version !== 1 || !["asl", "usl"].includes(sign.language) || !name || !(sign.frames?.length > 1)) {
      console.error(`${file}: skipped something that is not a recorded sign.`);
      failed = true;
      continue;
    }
    const path = join(target, sign.language, `${name}.json`);
    const replaced = existsSync(path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(sign));
    console.log(`${replaced ? "replaced" : "added"} ${sign.language}/${name}.json`);
  }
}
process.exit(failed ? 1 : 0);
