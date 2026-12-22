// Regenerates src/bindings from the Rust types (ts-rs exports them during tests).
import { spawnSync } from "node:child_process";
import { globSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// Exported names are global in src/bindings: ts-rs silently keeps only one of two homonyms.
const exported = new Map();
for (const file of globSync(["crates/*/src/**/*.rs", "src-tauri/src/**/*.rs"], { cwd: root })) {
  // Only forge exports to its own subdirectory.
  const scope = /crates[\\/]forge/.test(file) ? "forge/" : "";
  const source = readFileSync(new URL(`../${file.replaceAll("\\", "/")}`, import.meta.url), "utf8");
  const types = source.matchAll(
    /#\[ts\([^\]]*\bexport\b[^\]]*\)\](?:\s*#\[[^\]]*\])*\s*pub (?:struct|enum) (\w+)/g,
  );
  for (const [, name] of types) exported.set(scope + name, [...(exported.get(scope + name) ?? []), file]);
}
const homonyms = [...exported].filter(([, files]) => files.length > 1);
for (const [name, files] of homonyms)
  console.error(`Two exported types are named ${name}: ${files.join(", ")}`);
if (homonyms.length > 0) process.exit(1);

// Emptied first, so that the files of removed types disappear.
rmSync(new URL("../src/bindings", import.meta.url), { recursive: true, force: true });
const { status, error } = spawnSync("cargo", ["test", "--workspace", "--lib", "--quiet", "export_bindings"], {
  cwd: root,
  stdio: "inherit",
});
if (error) console.error(`Could not run cargo: ${error.message}`);
process.exit(status ?? 1);
