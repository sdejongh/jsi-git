import type { CombinedLine } from "@/bindings/CombinedLine";
import type { DiffHunk } from "@/bindings/DiffHunk";
import type { DiffLine } from "@/bindings/DiffLine";
import type { DiffOptions } from "@/bindings/DiffOptions";
import type { DiffSides } from "@/bindings/DiffSides";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileDiff } from "@/bindings/FileDiff";

/** Differences of every kind, in the form git-core gives them. Also used by the tests of the viewer. */

/** Reads the hunks of a patch, as git-core does. `\r` at the end of a line means CRLF. */
export function parseHunks(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const raw of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(raw);
    if (header) {
      const [, oldStart, oldCount = "1", newStart, newCount = "1", heading = ""] = header;
      oldLine = Number(oldStart);
      newLine = Number(newStart);
      hunks.push({
        oldStart: oldLine,
        oldCount: Number(oldCount),
        newStart: newLine,
        newCount: Number(newCount),
        heading,
        lines: [],
      });
      continue;
    }
    const lines = hunks.at(-1)?.lines;
    if (!lines || raw === "") continue;
    if (raw.startsWith("\\")) {
      const last = lines.at(-1);
      if (last) last.ending = "none";
      continue;
    }
    const kind = raw.startsWith("+") ? "added" : raw.startsWith("-") ? "deleted" : "context";
    lines.push({
      kind,
      oldLine: kind === "added" ? null : oldLine++,
      newLine: kind === "deleted" ? null : newLine++,
      text: raw.slice(1).replace(/\r$/, ""),
      ending: raw.endsWith("\r") ? "crLf" : "lf",
      changed: [],
    });
  }
  for (const { lines } of hunks) markWords(lines);
  return hunks;
}

/** A simple stand-in for the comparison of git-core: what is between the common start and end of two lines. */
function markWords(lines: DiffLine[]): void {
  let start = 0;
  while (start < lines.length) {
    let middle = start;
    while (lines[middle]?.kind === "deleted") middle++;
    let end = middle;
    while (lines[end]?.kind === "added") end++;
    for (let i = 0; i < Math.min(middle - start, end - middle); i++) {
      const before = lines[start + i] as DiffLine;
      const after = lines[middle + i] as DiffLine;
      const shortest = Math.min(before.text.length, after.text.length);
      let prefix = 0;
      while (prefix < shortest && before.text[prefix] === after.text[prefix]) prefix++;
      let suffix = 0;
      while (suffix < shortest - prefix && before.text.at(-1 - suffix) === after.text.at(-1 - suffix))
        suffix++;
      if (prefix + suffix < shortest * 0.35) continue;
      for (const line of [before, after]) {
        const range = { start: prefix, end: line.text.length - suffix };
        line.changed = range.end > range.start ? [range] : [];
      }
    }
    start = Math.max(end, start + 1);
  }
}

export function createFileDiff(path: string, values: Partial<FileDiff> = {}): FileDiff {
  return {
    path,
    originalPath: null,
    change: "modified",
    oldMode: "100644",
    newMode: "100644",
    oldOid: "3f1c9a2d5b7e80416c2f9d3a8b1e4f7065c2d9ae",
    newOid: null,
    content: { type: "unchanged" },
    fingerprint: `${path.length.toString(16).padStart(4, "0")}a81f0c2d94b7`,
    canSelectLines: values.content?.type === "text",
    ...values,
  };
}

export const createTextDiff = (path: string, patch: string, values: Partial<FileDiff> = {}) =>
  createFileDiff(path, { content: { type: "text", hunks: parseHunks(patch) }, ...values });

export const rustPatch = `@@ -12,15 +12,22 @@ use crate::config::Limits;
 pub struct RateLimiter {
     buckets: DashMap<ApiKey, Bucket>,
-    per_minute: u32,
+    limits: Arc<Limits>,
+    clock: Clock,
 }
 
 impl RateLimiter {
-    pub fn check(&self, key: &ApiKey) -> bool {
-        self.buckets.entry(key.clone()).or_default().take()
+    /// Takes one token, or says how long to wait for the next one.
+    pub fn check(&self, key: &ApiKey) -> Result<(), RetryAfter> {
+        let limit = self.limits.for_key(key);
+        let mut bucket = self.buckets.entry(key.clone()).or_insert_with(|| Bucket::full(limit));
+        bucket.refill(self.clock.now(), limit);
+        bucket.take().ok_or_else(|| RetryAfter(bucket.next_token(limit)))
     }
 }
 
 /// Identifies the caller.
 #[derive(Debug, Clone, PartialEq, Eq, Hash)]
@@ -48,8 +55,10 @@ async fn middleware(State(limiter): State<RateLimiter>, request: Request, next: Next)
     let key = ApiKey::from_headers(request.headers())?;
-    if !limiter.check(&key) {
-        return Err(StatusCode::TOO_MANY_REQUESTS);
+    if let Err(RetryAfter(delay)) = limiter.check(&key) {
+        let seconds = delay.as_secs().max(1);
+        tracing::debug!(%key, seconds, "rate limited");
+        return Err(Error::rate_limited(seconds));
     }
     Ok(next.run(request).await)
 }
 
@@ -140,5 +149,5 @@ mod tests {
     #[tokio::test]
     async fn refuses_after_the_limit() {
-        let limiter = RateLimiter::new(60);
+        let limiter = RateLimiter::new(Limits::per_minute(60));
         for _ in 0..60 {
             assert!(limiter.check(&key()).is_ok());`;

export const markdownPatch = `@@ -1,5 +1,7 @@
 # Limits
 
-Each key may send 60 requests per minute.
+Each API key has its own bucket. The size of the bucket is the burst it allows,
+and the refill rate is the sustained rate.
 
 When a request is refused, the response carries a Retry-After header.
+Clients should wait that long before trying again.
\\ No newline at end of file`;

export const cssPatch = `@@ -1,6 +1,7 @@
 @media print {\r
-  nav,\r
-  footer {\r
+  nav,
+  footer,
+\t.toolbar {   
     display: none;\r
   }\r
 }\r`;

const conflict: [string, string][] = [
  ["  ", 'import { formatMoney } from "../lib/money";'],
  ["++", "<<<<<<< HEAD"],
  [" +", "const pageSize = 50;"],
  ["++", "======="],
  ["+ ", "const pageSize = 100;"],
  ["+ ", 'const currency = "EUR";'],
  ["++", ">>>>>>> release/4.2"],
  ["  ", ""],
  ["- ", "// TODO: read the page size from the settings"],
  ["  ", "export function Billing({ invoices }: Props) {"],
  ["++", "  // Merged by hand"],
  ["  ", "  const [page, setPage] = useState(0);"],
];

function createConflict(): CombinedLine[] {
  const kinds = { "+": "added", "-": "deleted", " ": "context" } as const;
  let line = 4;
  return conflict.map(([marks, text]) => ({
    sides: [...marks].map((mark) => kinds[mark as keyof typeof kinds]),
    newLine: marks.includes("-") ? null : line++,
    text,
    ending: "lf",
  }));
}

/** A new file with as many lines as asked, which look like data. */
export function createLongDiff(path: string, count: number): FileDiff {
  const lines = Array.from({ length: count }, (_, i): DiffLine => {
    const day = String((i % 28) + 1).padStart(2, "0");
    return {
      kind: "added",
      oldLine: null,
      newLine: i + 1,
      text: `INSERT INTO events (id, kind, at) VALUES (${i + 1}, 'click', '2026-11-${day}');`,
      ending: "lf",
      changed: [],
    };
  });
  const hunk = { oldStart: 0, oldCount: 0, newStart: 1, newCount: count, heading: "", lines };
  return createFileDiff(path, {
    change: "added",
    oldMode: null,
    oldOid: null,
    content: { type: "text", hunks: [hunk] },
  });
}

export interface DiffRequest {
  target: DiffTarget;
  path: string;
  options: DiffOptions;
}

export function createDiff({ path, options }: DiffRequest): FileDiff {
  const diff = createAnyDiff(path, options);
  return { ...diff, canSelectLines: diff.canSelectLines && (options.whitespace ?? "show") === "show" };
}

function createAnyDiff(path: string, options: DiffOptions): FileDiff {
  switch (path) {
    case "src/pages/Billing.tsx":
    case "package.json": {
      const lines = createConflict();
      return createFileDiff(path, {
        change: "unmerged",
        content: { type: "combined", hunks: [{ newStart: 4, newCount: 11, heading: "", lines }] },
      });
    }
    case "public/logo.png":
      return createFileDiff(path, { content: { type: "binary" } });
    case "figures/schéma général.svg":
      return createTextDiff(path, `@@ -0,0 +1 @@\n+${svg("#0b6e7f", 40)}`, {
        change: "added",
        oldMode: null,
        oldOid: null,
      });
    case "scripts/deploy.sh":
      return createFileDiff(path, { newMode: "100755" });
    case "vendor/charts":
      return createFileDiff(path, {
        oldMode: "160000",
        newMode: "160000",
        content: {
          type: "submodule",
          oldCommit: "77c0e11d0f3a92b8c5e64d1a7f2093be8c41d650",
          newCommit: "0d9be42a6c18f75e3b20d94c7a5e1f8362bd0c97",
          isDirty: true,
        },
      });
    case "legacy/print.css":
      return createTextDiff(path, cssPatch);
    case "public/app.min.js": {
      const code = "function a(b,c){return b.map(d=>d*c)}var e=a([1,2,3],4);".repeat(120);
      return createTextDiff(path, `@@ -1 +1 @@\n-${code}\n+${code.replace("4);", "8);")}`);
    }
    case "src/lib/currency.ts":
      return createTextDiff(
        path,
        '@@ -3,3 +3,3 @@\n export const symbols = {\n-  eur: "EUR",\n+  eur: "€",\n   usd: "$",',
        { change: "renamed", originalPath: "src/lib/devise.ts" },
      );
    case "fixtures/events.sql":
      return options.maxBytes
        ? createLongDiff(path, 100_000)
        : createFileDiff(path, { content: { type: "tooLarge" } });
    default:
      return createTextDiff(path, path.endsWith(".rs") ? rustPatch : markdownPatch);
  }
}

export const svg = (colour: string, radius: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect x="16" y="16" width="208" height="128" rx="14" fill="none" stroke="${colour}" stroke-width="8"/><circle cx="120" cy="80" r="${radius}" fill="${colour}"/></svg>`;

export function createSides(path: string): DiffSides {
  if (path.endsWith(".svg")) {
    return { old: null, new: textSide(svg("#0b6e7f", 40), "image/svg+xml") };
  }
  if (path.endsWith(".png")) {
    // The bytes are those of an SVG: a real picture would be long, and the viewer goes by the type.
    return {
      old: binarySide(svg("#0b6e7f", 28), "image/svg+xml"),
      new: binarySide(svg("#b4471f", 40), "image/svg+xml"),
    };
  }
  const text = Array.from({ length: 180 }, (_, i) => `    // line ${i + 1} of ${path}`).join("\n");
  return { old: textSide(text), new: textSide(text) };
}

const textSide = (text: string, mime = "text/plain") => ({
  oid: null,
  size: text.length,
  mime,
  isLfsPointer: false,
  data: { type: "text" as const, text, lossy: false },
});
const binarySide = (content: string, mime: string) => ({
  ...textSide(content, mime),
  data: { type: "binary" as const, base64: btoa(content) },
});
