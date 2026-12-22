// Regenerates src/bindings from the Rust types (ts-rs exports them during tests).
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
// Emptied first, so that the files of removed types disappear.
rmSync(new URL("../src/bindings", import.meta.url), { recursive: true, force: true });
const { status, error } = spawnSync("cargo", ["test", "--workspace", "--lib", "--quiet", "export_bindings"], {
  cwd: root,
  stdio: "inherit",
});
if (error) console.error(`Could not run cargo: ${error.message}`);
process.exit(status ?? 1);
