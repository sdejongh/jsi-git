// Runs the end-to-end tests on the real application: `npm run e2e`, or `npm run e2e -- -t "undo"`.
// The application is built first when a source is newer than it; `-- --no-build` keeps it as it is, and
// `-- --build-only` stops there.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, globSync, mkdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { platform } from "node:process";

if (platform !== "linux") {
  console.error("The end-to-end tests only run on Linux: tauri-driver has no virtual screen elsewhere.");
  process.exit(1);
}

// Rust may have been installed since the shell was opened.
process.env.PATH = `${process.env.PATH}:${join(homedir(), ".cargo", "bin")}`;

function run(command, args, env = process.env) {
  const { status, error } = spawnSync(command, args, { stdio: "inherit", env });
  if (error) {
    console.error(`${command}: ${error.message}. Run ./scripts/setup-dev.sh to install what the tests need.`);
    process.exit(1);
  }
  if (status !== 0) process.exit(status ?? 1);
}

const own = ["--no-build", "--build-only", "--"];
const args = process.argv.slice(2).filter((arg) => !own.includes(arg));
// A copy: `cargo test` and `cargo build` replace the one of target/debug with a variant that looks for the
// development server, and only shows an empty page without it.
const application = "target/e2e/jsi-git";
const sources = [
  ...globSync("{src,src-tauri,crates,public}/**/*", {
    exclude: (path) => /(^|\/)(target|gen|bindings)$/.test(path),
  }),
  "Cargo.lock",
  "Cargo.toml",
  "index.html",
  "package-lock.json",
  "vite.config.ts",
];
const built = existsSync(application) ? statSync(application).mtimeMs : 0;
if (!process.argv.includes("--no-build") && sources.some((path) => statSync(path).mtimeMs > built)) {
  run("npm", ["run", "tauri", "build", "--", "--debug", "--no-bundle"]);
  mkdirSync("target/e2e", { recursive: true });
  copyFileSync("target/debug/jsi-git", application);
}
if (process.argv.includes("--build-only")) process.exit(0);

rmSync("e2e/artifacts", { recursive: true, force: true });

// Its own screen and its own message bus: a test never shows a window on the desktop, never talks to the
// JSI Git that is open there, and never reaches the keyring or the portals. The bus starts no service.
const env = { ...process.env, GDK_BACKEND: "x11", GTK_A11Y: "none", NO_AT_BRIDGE: "1" };
delete env.WAYLAND_DISPLAY;
const screen = ["--auto-servernum", "--server-args=-screen 0 1600x1000x24"];
run(
  "xvfb-run",
  [
    ...screen,
    "dbus-run-session",
    "--config-file=e2e/bus.conf",
    "--",
    "npx",
    "vitest",
    "run",
    "--config",
    "e2e/vitest.config.ts",
    ...args,
  ],
  env,
);
