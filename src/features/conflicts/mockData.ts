import type { ConflictContent } from "@/bindings/ConflictContent";
import type { ConflictEntryKind } from "@/bindings/ConflictEntryKind";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import type { ConflictKind } from "@/bindings/ConflictKind";
import type { ConflictRegion } from "@/bindings/ConflictRegion";
import type { ConflictVersion } from "@/bindings/ConflictVersion";
import type { TextEncoding } from "@/bindings/TextEncoding";
import { pushBlock, type TextContent } from "./model/regions";

/** Conflicts for the browser and the tests: at least one of each kind. */
export interface Fixture {
  file: ConflictedFile;
  content: ConflictContent;
  /** Base64, for the previews of images. */
  images?: { ours: string; theirs: string };
}

export interface Labels {
  ours: string;
  theirs: string;
}

/** A conflict: ours, base, theirs. Strings are the lines around. */
type Part = string | [ours: string, base: string | null, theirs: string];

const line = (marker: string, label: string) => `${marker.repeat(7)}${label && ` ${label}`}\n`;

/** The text git leaves in a file, as the default `merge` style writes it. */
export function writeRegions(regions: readonly ConflictRegion[]): string {
  return regions
    .flatMap((region) =>
      region.type === "text"
        ? [region.text]
        : [
            line("<", region.oursLabel),
            region.ours,
            line("=", ""),
            region.theirs,
            line(">", region.theirsLabel),
          ],
    )
    .reduce(pushBlock, "");
}

export function textContent(
  parts: readonly Part[],
  labels: Labels,
  encoding: TextEncoding = "utf8",
): TextContent {
  const side = (index: 0 | 1 | 2) =>
    parts.map((part) => (typeof part === "string" ? part : (part[index] ?? ""))).join("");
  const regions = parts.map(
    (part): ConflictRegion =>
      typeof part === "string"
        ? { type: "text", text: part }
        : {
            type: "conflict",
            ours: part[0],
            base: part[1],
            theirs: part[2],
            oursLabel: labels.ours,
            theirsLabel: labels.theirs,
          },
  );
  const hasBase = parts.every((part) => typeof part === "string" || part[1] !== null);
  return {
    type: "text",
    ours: side(0),
    base: hasBase ? side(1) : null,
    theirs: side(2),
    worktree: writeRegions(regions),
    regions,
    encoding,
  };
}

let created = 0;
function version(kind: ConflictEntryKind): ConflictVersion {
  created++;
  return { kind, oid: (created * 0x9e3779b1).toString(16).padStart(12, "0").repeat(4).slice(0, 40) };
}

function file(
  path: string,
  kind: ConflictKind,
  cause: string | null = "contents",
  entry: ConflictEntryKind = "file",
  related: string[] = [],
): ConflictedFile {
  const has = (...kinds: ConflictKind[]) => (kinds.includes(kind) ? version(entry) : null);
  return {
    path,
    kind,
    cause,
    related,
    base: has("bothModified", "bothDeleted", "deletedByUs", "deletedByThem"),
    ours: has("bothModified", "bothAdded", "addedByUs", "deletedByThem"),
    theirs: has("bothModified", "bothAdded", "addedByThem", "deletedByUs"),
  };
}

/** A text that only one side has. */
function oneSided(item: ConflictedFile, base: string, changed: string): Fixture {
  return {
    file: item,
    content: {
      type: "text",
      base: item.base && base,
      ours: item.ours && changed,
      theirs: item.theirs && changed,
      worktree: item.ours || item.theirs ? changed : null,
      regions: [{ type: "text", text: changed }],
      encoding: "utf8",
    },
  };
}

const text = (path: string, labels: Labels, parts: Part[], kind: ConflictKind = "bothModified"): Fixture => ({
  file: file(path, kind),
  content: textContent(parts, labels),
});

/* ------------------------------------------------------- merge of a release */

const release: Labels = { ours: "HEAD", theirs: "release/4.2" };

export const billing = (): Fixture[] => [
  text("src/pages/Billing.tsx", release, [
    `import { useState } from "react";
`,
    [
      `import { Card, PageHeader, Table } from "@/ui";
import { formatMoney } from "@/lib/money";
`,
      `import { Card, PageHeader, Table } from "@/ui";
import { formatPrice } from "@/lib/price";
`,
      `import { Card, Notice, PageHeader, Table } from "@/ui";
import { formatPrice } from "@/lib/price";
`,
    ],
    `import { useInvoices, usePlan } from "@/api/billing";

const pageSize = 25;

export function Billing() {
  const [page, setPage] = useState(0);
  const { data: plan } = usePlan();
`,
    [
      `  const { data: invoices, isPending } = useInvoices({ page, pageSize });
  const total = invoices?.reduce((sum, invoice) => sum + invoice.amount, 0) ?? 0;
`,
      `  const { data: invoices } = useInvoices({ page });
`,
      `  const { data: invoices, error } = useInvoices({ page });
`,
    ],
    `
  return (
    <>
      <PageHeader title="Billing" description={plan?.name} />
`,
    [
      `      <Card title="This month">
        <strong>{formatMoney(total, plan?.currency)}</strong>
      </Card>
`,
      "",
      `      {error && <Notice tone="danger">Invoices could not be loaded.</Notice>}
`,
    ],
    `      <Table rows={invoices ?? []} onPageChange={setPage} />
    </>
  );
}
`,
  ]),
  text("package.json", release, [
    `{
  "name": "harbor-web",
  "private": true,
`,
    [
      `  "version": "4.3.0-dev",
`,
      `  "version": "4.1.0",
`,
      `  "version": "4.2.0",
`,
    ],
    `  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build"
  }
}
`,
  ]),
];

/* --------------------------------------------------- one conflict of each kind */

const develop: Labels = { ours: "HEAD", theirs: "develop" };

const marker = {
  ours: "iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAMAAADVRocKAAAACVBMVEUAAADWRUH////0AdiBAAAAA3RSTlMA//9EUNYhAAAA0ElEQVR42u3YORbDIBAE0a77X9qZFVkblBB4Oob+iZ5gSCqVyn+Fb9RyA+FH5PpeBKgCh7H72wRwBXAFcAVwBZAFGwBXAFmwgb2WLsJBgwJcXNDY3yqc2dwXuL1oEHBy631hPaB1XQH1FQnA/P+iAb/r3geOfmQOOfT7Xlvmv9n5l98F5gN/hPKHQH+M9Qdx/ynBfwzxn3MeAPQXrz0hkwD2q+MDQOx+H4jd7wOx+xummdcAsft9IHa/D8Tu34RMC8Tu94HY/T4Qu98HKpUV8wElbwkzmCGJ5wAAAABJRU5ErkJggg==",
  theirs:
    "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAMAAAD04JH5AAAACVBMVEUAAAAmeMT///9ipfumAAAAA3RSTlMA//9EUNYhAAABBUlEQVR42u3aQQ7CMAxEUY/vf2jEAlQJWhKE840y/wD1Uxe0jYlw7ut0CB2+HqHT4PFLCPoYPL6WILECiRVIqECT0fN/LqABEiuQWIHECiRYQAMkWEADJFhwfvF8VgkYGH9JKANkjgmKAPmmGsD4/CJBT0DmhKAAkDkjWHgDKm7B3PyCW2CAAQYY0BKw9KcYfxj1fBzv9UaEv5R2fS1f+GGCf5rxH6c+H/AZUYNjOv6gkj+q9Wl5g4UFv7JpsLTi13b84pJf3TZYXjdY318IYhtA0PPp/5B0AAQ9/1UQwQpiQ0DQ84+C2BQQ9PyHIDYGBD3/LojNAc4555xzzjnnnHPOuf/vBr2kEYGeSHb6AAAAAElFTkSuQmCC",
};

export function everyKind(): Fixture[] {
  const names = ["src/util/geo.ts", "src/geo/distance.ts", "src/lib/geography.ts"];
  const distance = `export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
`;
  const relatedTo = (path: string) => names.filter((name) => name !== path);
  const link = file("config/current", "bothModified", "contents", "symlink");
  return [
    text("src/map/Viewport.ts", develop, [
      `import type { Point, Size } from "./types";

export class Viewport {
`,
      [
        `  readonly minZoom = 2;
  readonly maxZoom = 20;
`,
        `  readonly minZoom = 1;
  readonly maxZoom = 18;
`,
        `  readonly minZoom = 1;
  readonly maxZoom = 22;
`,
      ],
      `
  constructor(
    public center: Point,
    public zoom: number,
    private size: Size,
  ) {}

  /** Moves the map by a number of pixels. */
  pan(dx: number, dy: number): void {
`,
      [
        `    const scale = this.scale();
    this.center = { x: this.center.x - dx / scale, y: this.center.y - dy / scale };
    this.clamp();
`,
        `    this.center = { x: this.center.x - dx, y: this.center.y - dy };
`,
        `    this.center = { x: this.center.x - dx, y: this.center.y - dy };
    this.emit("move");
`,
      ],
      `  }

  private scale(): number {
    return 2 ** this.zoom;
  }
`,
      [
        "",
        `
  /** Kept for the old embedding API. */
  legacyBounds(): number[] {
    return [this.center.x, this.center.y, this.size.width, this.size.height];
  }
`,
        `
  /** Kept for the old embedding API. */
  legacyBounds(): number[] {
    const { x, y } = this.center;
    return [x, y, x + this.size.width, y + this.size.height];
  }
`,
      ],
      `}
`,
      [
        `
export const defaultViewport = new Viewport({ x: 0, y: 0 }, 3, { width: 800, height: 600 });
`,
        "",
        `
export function isInside(point: Point, size: Size): boolean {
  return point.x >= 0 && point.y >= 0 && point.x < size.width && point.y < size.height;
}
`,
      ],
    ]),
    text(
      "src/map/layers.ts",
      develop,
      [
        `export type LayerId = string;

`,
        [
          `export const layers = ["roads", "labels", "transit"] as const;
`,
          null,
          `export const layers = ["roads", "terrain", "labels"] as const;
export const defaultLayer = "roads";
`,
        ],
      ],
      "bothAdded",
    ),
    oneSided(
      file("docs/offline.md", "deletedByUs", "modify/delete"),
      `# Offline maps

Tiles are kept for 7 days.
`,
      `# Offline maps

Tiles are kept for 30 days, then downloaded again.
`,
    ),
    oneSided(
      file("src/legacy/tiles.ts", "deletedByThem", "modify/delete"),
      `export const tileUrl = (z: number, x: number, y: number) => \`/tiles/\${z}/\${x}/\${y}.png\`;
`,
      `export const tileUrl = (z: number, x: number, y: number) => \`/v2/tiles/\${z}/\${x}/\${y}.webp\`;
`,
    ),
    oneSided(
      file(names[0] as string, "bothDeleted", "rename/rename", "file", relatedTo(names[0] as string)),
      distance,
      "",
    ),
    oneSided(
      file(names[1] as string, "addedByUs", "rename/rename", "file", relatedTo(names[1] as string)),
      distance,
      distance,
    ),
    oneSided(
      file(names[2] as string, "addedByThem", "rename/rename", "file", relatedTo(names[2] as string)),
      distance,
      distance,
    ),
    oneSided(
      file("src/ui/SidePanel.tsx", "deletedByThem", "rename/delete", "file", ["src/ui/OldPanel.tsx"]),
      `export const SidePanel = () => <aside />;
`,
      `export const SidePanel = () => <aside className="panel" />;
`,
    ),
    {
      file: file("assets/marker.png", "bothModified", "binary"),
      content: { type: "binary" },
      images: marker,
    },
    { file: file("assets/world.mbtiles", "bothModified", "binary"), content: { type: "binary" } },
    {
      file: link,
      content: {
        type: "symlink",
        base: "staging.toml",
        ours: "production.toml",
        theirs: "regions/europe.toml",
      },
    },
    { file: file("vendor/proj", "bothModified", "submodule", "submodule"), content: { type: "submodule" } },
    { file: file("data/cities.json", "bothModified"), content: { type: "tooLarge" } },
    {
      // The name and the text are in Latin-1, so git gives bytes that are not UTF-8.
      file: file("docs/r\u0000e9sum\u0000e9.txt", "bothModified"),
      content: textContent(
        [
          `Résumé du projet

`,
          [
            `Les cartes sont mises à jour chaque nuit.
`,
            `Les cartes sont mises à jour chaque semaine.
`,
            `Les cartes sont mises à jour chaque mois.
`,
          ],
          `Contact : équipe cartographie
`,
        ],
        develop,
        "latin1",
      ),
    },
  ];
}

/* ---------------------------------------------------------------- a rebase */

const replayed: Labels = { ours: "HEAD", theirs: "3c1b7de (perf: compute waves on the GPU)" };

export const shaders = (): Fixture[] => [
  text("src/shaders/water.wgsl", replayed, [
    `struct Water {
  level: f32,
`,
    [
      `  tint: vec4<f32>,
  time: f32,
`,
      `  time: f32,
`,
      `  time: f32,
  wind: vec2<f32>,
`,
    ],
    `}

@group(0) @binding(0) var<uniform> water: Water;

@fragment
fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
`,
    [
      `  let wave = sin(uv.x * 40.0 + water.time) * 0.02;
  return mix(water.tint, vec4(1.0), wave);
`,
      `  let wave = sin(uv.x * 40.0 + water.time) * 0.02;
  return vec4(0.1, 0.3, 0.6 + wave, 1.0);
`,
      `  let wave = sin(dot(uv, water.wind) * 40.0 + water.time) * 0.02;
  return vec4(0.1, 0.3, 0.6 + wave, 1.0);
`,
    ],
    `}
`,
  ]),
  text("src/render/pipeline.ts", replayed, [
    `export const passes = [
  "shadow",
`,
    [
      `  "opaque",
  "sky",
`,
      `  "opaque",
`,
      `  "opaque",
  "water",
`,
    ],
    `  "post",
];
`,
  ]),
];

/** The next stop of the same rebase. */
export const shadersLater = (): Fixture[] => [
  text("src/shaders/sky.wgsl", { ours: "HEAD", theirs: "8842f0a (feat: sunrise colours)" }, [
    `const horizon = vec3(0.9, 0.7, 0.5);
`,
    [
      `const zenith = vec3(0.1, 0.2, 0.5);
`,
      `const zenith = vec3(0.2, 0.4, 0.8);
`,
      `const zenith = vec3(0.3, 0.3, 0.7);
`,
    ],
  ]),
];

/* ----------------------------------------------------------------- a stash */

export const stashed = (): Fixture[] => [
  text("notes/ideas.md", { ours: "Updated upstream", theirs: "Stashed changes" }, [
    `# Ideas

`,
    [
      `- Offline mode (planned for March)
`,
      `- Offline mode
`,
      `- Offline mode, with a size limit
`,
    ],
    `- Shared lists
`,
  ]),
];

/** The same conflict in each of these files. */
export const conflictsIn = (paths: readonly string[]): Fixture[] =>
  paths.map((path) => {
    const [fixture] = billing() as [Fixture];
    return { ...fixture, file: { ...fixture.file, path } };
  });
