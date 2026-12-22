import { Folder, FolderOpen, FolderPlus, MoreHorizontal, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SparseFolder } from "@/bindings/SparseFolder";
import type { SparseOptions } from "@/bindings/SparseOptions";
import type { SparseState } from "@/bindings/SparseState";
import {
  Button,
  Checkbox,
  EmptyState,
  Explain,
  Field,
  IconButton,
  Menu,
  Segmented,
  Textarea,
  type TreeNode,
  VirtualTree,
} from "@/components";
import type { RepoId } from "@/ipc/types";
import { add, apply, disable, reapply } from "./actions";
import { Effect } from "./Effect";
import {
  childrenByFolder,
  choiceOf,
  currentChoice,
  isSame,
  parentsOf,
  readPatterns,
  toggle,
  toNodes,
} from "./model";

export function ChooseTab({
  repoId,
  state,
  folders,
}: {
  repoId: RepoId;
  state: SparseState;
  folders: readonly SparseFolder[];
}) {
  const { t } = useTranslation("sparse");
  const [kind, setKind] = useState<"folders" | "patterns">(
    state.enabled && !state.cone ? "patterns" : "folders",
  );
  const current = useMemo(() => currentChoice(state, folders), [state, folders]);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(current);
  const [typed, setTyped] = useState(state.enabled && !state.cone ? state.patterns.join("\n") : "/*\n");
  const [sparseIndex, setSparseIndex] = useState(state.sparseIndex);
  const [selected, setSelected] = useState<string[]>([]);

  const children = useMemo(() => childrenByFolder(folders), [folders]);
  const nodes = useMemo(() => toNodes(children), [children]);
  const parents = useMemo(() => parentsOf(chosen), [chosen]);
  const known = useMemo(() => new Set(folders.map(({ path }) => path)), [folders]);
  const elsewhere = [...chosen].filter((path) => !known.has(path));

  const isPatterns = kind === "patterns";
  const entries = useMemo(
    () => (isPatterns ? readPatterns(typed) : [...chosen].sort()),
    [isPatterns, typed, chosen],
  );
  const options: SparseOptions = {
    ...(isPatterns && { patterns: true }),
    ...(sparseIndex !== state.sparseIndex && { sparseIndex }),
  };
  const isUnchanged =
    sparseIndex === state.sparseIndex &&
    (isPatterns
      ? state.enabled && !state.cone && isSame(new Set(entries), new Set(state.patterns))
      : !(state.enabled && !state.cone) && isSame(chosen, current));

  const change = (items: readonly TreeNode<SparseFolder>[]) => {
    const [first] = items;
    if (!first) return;
    // Several rows end up in the same state: the one that the first does not have.
    const isIn = choiceOf(chosen, parents, first.key) === "all";
    let next: ReadonlySet<string> = chosen;
    for (const { key } of items) {
      if ((choiceOf(next, parentsOf(next), key) === "all") === isIn) next = toggle(next, key, children);
    }
    setChosen(next);
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-line border-b px-pad py-2">
        <p className="min-w-0 flex-1 basis-60 font-medium">
          {t(!state.enabled ? "state.all" : state.cone ? "state.folders" : "state.patterns")}
        </p>
        <Segmented
          label={t("kind.label")}
          value={kind}
          onValueChange={setKind}
          options={[
            { value: "folders", label: t("kind.folders") },
            { value: "patterns", label: t("kind.patterns") },
          ]}
        />
        {state.enabled && (
          <>
            <Button size="sm" icon={RotateCcw} onClick={() => void disable(repoId)}>
              {t("disable.open")}
            </Button>
            <Menu
              align="end"
              trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("actions")} />}
              entries={[
                {
                  id: "reapply",
                  label: t("reapply.open"),
                  hint: t("reapply.hint"),
                  onSelect: () => void reapply(repoId, state),
                },
              ]}
            />
          </>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {isPatterns ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-pad">
              <Explain className="mb-3">{t("patterns.explain")}</Explain>
              <Field label={t("patterns.label")} help={t("patterns.help")}>
                <Textarea
                  mono
                  rows={12}
                  value={typed}
                  spellCheck={false}
                  onChange={({ target }) => setTyped(target.value)}
                />
              </Field>
            </div>
          ) : folders.length === 0 ? (
            <EmptyState icon={Folder} title={t("noFolder")} description={t("noFolderHelp")} />
          ) : (
            <>
              <Explain className="shrink-0 px-pad py-2">{t("folders.explain")}</Explain>
              <VirtualTree
                nodes={nodes}
                label={t("folders.label")}
                selectionMode="multiple"
                getText={({ data }) => data.path.slice(data.path.lastIndexOf("/") + 1)}
                getLabel={({ data }) =>
                  [
                    data.path,
                    t(`folders.${choiceOf(chosen, parents, data.path)}`),
                    t("folders.files", { count: data.files }),
                  ].join(", ")
                }
                selectedKeys={selected}
                onSelectionChange={(keys) => setSelected(keys)}
                onSpace={change}
                onActivate={(node) => change([node])}
                contextMenu={([node]) =>
                  node &&
                  state.enabled &&
                  state.cone &&
                  choiceOf(current, parentsOf(current), node.key) !== "all"
                    ? [
                        {
                          id: "add",
                          label: t("add.open"),
                          icon: FolderPlus,
                          onSelect: () => void add(repoId, node.key),
                        },
                      ]
                    : []
                }
                renderRow={(node, { expanded }) => {
                  const { path, files } = node.data;
                  const choice = choiceOf(chosen, parents, path);
                  const Icon = expanded ? FolderOpen : Folder;
                  return (
                    <>
                      <span className="flex" onPointerDown={(event) => event.stopPropagation()}>
                        <Checkbox
                          tabIndex={-1}
                          checked={choice === "some" ? "indeterminate" : choice === "all"}
                          onCheckedChange={() => change([node])}
                          ariaLabel={path}
                        />
                      </span>
                      <Icon className="ml-2 size-icon shrink-0 text-subtle" aria-hidden />
                      <span
                        className={`ml-2 min-w-0 flex-1 truncate ${choice === "none" ? "text-muted" : ""}`}
                      >
                        {path.slice(path.lastIndexOf("/") + 1)}
                      </span>
                      <span className="tabular ml-3 text-sm text-subtle">
                        {t("folders.files", { count: files })}
                      </span>
                    </>
                  );
                }}
              />
              {elsewhere.length > 0 && (
                <p className="shrink-0 border-line border-t px-pad py-2 text-muted text-sm">
                  {t("folders.elsewhere", { paths: elsewhere.join(", ") })}
                </p>
              )}
            </>
          )}
        </div>
        <Effect
          repoId={repoId}
          entries={entries}
          options={options}
          isUnchanged={isUnchanged}
          sparseIndex={sparseIndex}
          onSparseIndexChange={setSparseIndex}
          onReset={() => {
            setChosen(current);
            setSparseIndex(state.sparseIndex);
            if (state.enabled && !state.cone) setTyped(state.patterns.join("\n"));
          }}
          onApply={() => void apply(repoId, entries, options)}
        />
      </div>
    </div>
  );
}
