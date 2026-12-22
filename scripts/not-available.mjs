// Placeholder for npm scripts whose implementation lives in a part of the project that is not merged yet.
const reasons = {
  bindings:
    "Type generation needs the Rust workspace (ts-rs). Until it is wired, provisional types live in src/ipc/types.ts.",
  e2e: "End-to-end tests need the built Tauri app and tauri-driver. They are not set up yet.",
};
const name = process.argv[2] ?? "";
console.error(`npm run ${name}: not available yet. ${reasons[name] ?? ""}`);
process.exit(1);
