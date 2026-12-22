import type { ArchiveOptions } from "@/bindings/ArchiveOptions";
import type { BlobContent } from "@/bindings/BlobContent";
import type { FileAttribute } from "@/bindings/FileAttribute";
import type { LastChange } from "@/bindings/LastChange";
import type { SaveOptions } from "@/bindings/SaveOptions";
import type { TreeEntry } from "@/bindings/TreeEntry";
import { changed, logCommand, type MockHandlers, mockError, mockRepo } from "@/ipc/mock";
import { fileText, type MockFile, mockCommit, mockFiles } from "@/ipc/mock/files";
import type { RepoId } from "@/ipc/types";
import { byKindThenPath } from "./entries";

interface At {
  repoId: RepoId;
  revision: string;
}

const sizeOf = (path: string, file: MockFile) =>
  file.size ?? new TextEncoder().encode(fileText(path, file) ?? "").length;

function tree({ repoId, revision, directory }: At & { directory: string | null }): TreeEntry[] {
  const prefix = directory === null ? "" : `${directory}/`;
  const entries = new Map<string, TreeEntry>();
  for (const [path, file] of mockFiles(repoId, revision)) {
    if (!path.startsWith(prefix)) continue;
    const slash = path.indexOf("/", prefix.length);
    const own = slash === -1 ? path : path.slice(0, slash);
    const isFolder = slash !== -1;
    entries.set(own, {
      name: own.slice(prefix.length),
      path: own,
      kind: isFolder ? "directory" : file.kind,
      mode: isFolder ? "040000" : file.kind === "executable" ? "100755" : "100644",
      oid: mockCommit(repoId, revision).oid,
      size: isFolder || file.kind === "submodule" ? null : sizeOf(path, file),
    });
  }
  if (directory !== null && entries.size === 0)
    throw mockError("pathNotFound", `'${directory}' does not exist`);
  logCommand(repoId, ["ls-tree", "-z", "--long", directory ? `${revision}:${directory}` : revision], 8);
  return [...entries.values()].sort(byKindThenPath);
}

const hash = (text: string) => [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);

function lastChanges(args: At & { directory: string | null }): LastChange[] {
  const { commits } = mockRepo(args.repoId);
  const start = commits.indexOf(mockCommit(args.repoId, args.revision));
  return tree(args).map(({ path }) => {
    const commit = commits[Math.min(commits.length - 1, start + (hash(path) % 40))] ?? commits[0];
    const { oid, author, committer, subject } = commit as NonNullable<typeof commit>;
    return { path, oid, authorName: author.name, time: committer.time, subject };
  });
}

function read({ repoId, revision, path, maxBytes }: At & { path: string; maxBytes?: number }): BlobContent {
  const file = mockFiles(repoId, revision).get(path);
  if (!file) throw mockError("pathNotFound", `'${path}' does not exist in '${revision}'`);
  const size = sizeOf(path, file);
  const mime = file.mime ?? "text/plain";
  const common = { oid: mockCommit(repoId, revision).oid, size, mime, isLfsPointer: file.lfs ?? false };
  logCommand(repoId, ["cat-file", "blob", `${revision}:${path}`], 6);
  if (size > (maxBytes ?? 5 * 1024 * 1024)) return { ...common, data: { type: "tooLarge" } };
  const text = fileText(path, file);
  if (text === null) {
    // A real picture would be long: the bytes of an image are those of a small drawing.
    const drawing = mime.startsWith("image/")
      ? '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="18" fill="#b4471f"/></svg>'
      : "\0\x01\x02";
    const shown = mime.startsWith("image/") ? "image/svg+xml" : mime;
    return { ...common, mime: shown, data: { type: "binary", base64: btoa(drawing) } };
  }
  return { ...common, data: { type: "text", text, lossy: false } };
}

/** Files written outside the repository, to refuse replacing them without asking. */
const written = new Set<string>();

function writeOutside(destination: string, overwrite: boolean | undefined, confirmed: boolean | undefined) {
  if (!/^(\/|[A-Za-z]:)/.test(destination))
    throw mockError("invalidInput", `'${destination}' is not an absolute path`);
  if (written.has(destination)) {
    if (!overwrite) throw mockError("alreadyExists", `'${destination}' already exists`);
    if (!confirmed) throw mockError("confirmationRequired", "replacing a file needs a confirmation");
  }
  written.add(destination);
}

function attributes({ paths }: { paths: string[] }): FileAttribute[] {
  return paths.flatMap((path) => {
    const list: [string, string][] = path.endsWith(".sh")
      ? [
          ["text", "set"],
          ["eol", "lf"],
        ]
      : path.endsWith(".png")
        ? [["binary", "set"]]
        : path.endsWith(".bin")
          ? [["filter", "lfs"]]
          : [];
    return list.map(([name, value]) => ({ path, name, value }));
  });
}

export const mockHandlers: MockHandlers = {
  files_tree: tree,
  files_last_changes: lastChanges,
  files_read: read,
  files_save: (
    args: At & { path: string; destination: string; options: SaveOptions; confirmed: boolean },
  ) => {
    writeOutside(args.destination, args.options.overwrite, args.confirmed);
    logCommand(args.repoId, ["cat-file", "blob", `${args.revision}:${args.path}`], 9);
  },
  files_archive: (args: At & { destination: string; options: ArchiveOptions; confirmed: boolean }) => {
    writeOutside(args.destination, args.options.overwrite, args.confirmed);
    logCommand(args.repoId, ["archive", `--output=${args.destination}`, args.revision], 140);
  },
  files_attributes: attributes,
  restore_paths: ({
    repoId,
    paths,
    options,
  }: {
    repoId: RepoId;
    paths: string[];
    options: { source: string };
  }) => {
    const id = `restore-${Date.now()}`;
    mockRepo(repoId).undo.unshift({ id, label: "Restore", createdAt: new Date().toISOString() });
    logCommand(repoId, ["restore", `--source=${options.source}`, "--worktree", "--", ...paths], 18);
    changed(repoId, "status");
  },
};
