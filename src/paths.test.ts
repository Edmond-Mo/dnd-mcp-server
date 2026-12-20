import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const srcDir = path.dirname(fileURLToPath(import.meta.url));

// dataDir is read once at import, so each case runs in a fresh process.
function dataDirWith(env: NodeJS.ProcessEnv): string {
  return execFileSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", `import("${path.join(srcDir, "paths.ts")}").then(m => process.stdout.write(m.dataDir))`],
    { env: { ...process.env, DND_MCP_DATA_DIR: "", ...env }, encoding: "utf8" },
  );
}

describe("dataDir", () => {
  test("defaults to the repo's data/ folder", () => {
    assert.equal(dataDirWith({}), path.join(srcDir, "../data"));
  });

  test("DND_MCP_DATA_DIR overrides it", () => {
    assert.equal(dataDirWith({ DND_MCP_DATA_DIR: "/tmp/dnd-elsewhere" }), "/tmp/dnd-elsewhere");
  });
});
