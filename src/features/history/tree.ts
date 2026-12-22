import type { FileChange } from "@/bindings/FileChange";
import type { TreeNode } from "@/components";

type Node = TreeNode<FileChange | null> & { children?: Node[] };

/** Folders then files, with a folder that only holds a folder written on one line. Folder keys start with NUL. */
export function fileTree(files: readonly FileChange[]) {
  const root: Node[] = [];
  const folders: string[] = [];
  for (const file of files) {
    const parts = file.path.split("/");
    let level = root;
    for (let depth = 0; depth < parts.length - 1; depth++) {
      const key = `\0${parts.slice(0, depth + 1).join("/")}`;
      let folder = level.find((node) => node.key === key);
      if (!folder) {
        folder = { key, data: null, children: [] };
        level.push(folder);
        folders.push(key);
      }
      level = folder.children as Node[];
    }
    level.push({ key: file.path, data: file });
  }
  /** What each folder row shows: its path below the folder above. */
  const labels = new Map<string, string>();
  let rows = files.length;
  const tidy = (nodes: Node[], skip: number): Node[] =>
    nodes
      .map((node) => {
        if (!node.children) return node;
        let folder = node;
        while (folder.children?.length === 1 && folder.children[0]?.children) folder = folder.children[0];
        labels.set(folder.key, folder.key.slice(skip));
        rows++;
        return { ...folder, children: tidy(folder.children as Node[], folder.key.length + 1) };
      })
      .sort((a, b) => Number(!a.children) - Number(!b.children));
  const tree = tidy(root, 1);
  return { nodes: tree, folders, labels, rows };
}
