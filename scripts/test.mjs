// Runs the tests in test/. Vite bundles each one first, so they can import the app's code and data
// the way the app does, then Node's own test runner runs them.
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { build } from "vite";

const files = readdirSync("test").filter((f) => f.endsWith(".test.ts"));
// Not in a folder starting with a dot: Node skips those when it looks for tests.
const outDir = "dist-test";
await build({
  configFile: false,
  logLevel: "error",
  publicDir: false,
  build: {
    ssr: true,
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: files.map((f) => `test/${f}`), output: { entryFileNames: "[name].mjs" } },
  },
});
const run = spawnSync(process.execPath, ["--test", ...files.map((f) => `${outDir}/${f.replace(/\.ts$/, ".mjs")}`)], {
  stdio: "inherit",
});
process.exit(run.status ?? 1);
