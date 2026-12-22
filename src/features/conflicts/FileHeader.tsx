import { EllipsisVertical } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import { Banner, Button, FilePath, IconButton, Menu, type MenuEntry, PanelHeader } from "@/components";
import { formatCommand } from "@/components/CommandPreview";
import { useMergeTools } from "@/ipc/conflict";
import { cancelOperation } from "@/ipc/operation";
import type { RepoId } from "@/ipc/types";
import { acceptAsIs, openInTool, restore, takeSide } from "./actions";
import { displayPath } from "./model/paths";
import { sides } from "./model/sides";
import type { SideNames } from "./names";
import { useRunningTool } from "./store";

export interface FileHeaderProps {
  repoId: RepoId;
  file: ConflictedFile;
  names: SideNames;
  /** Whether an external merge tool can open the file. */
  isText: boolean;
  /** Entries of the caller, first in the menu. */
  entries?: readonly MenuEntry[];
  actions?: ReactNode;
}

/** The title bar of a file in conflict, with the actions on the whole file. */
export function FileHeader({ repoId, file, names, isText, entries = [], actions }: FileHeaderProps) {
  const { t } = useTranslation("conflicts");
  const { data: tools } = useMergeTools(repoId);
  const running = useRunningTool((state) => state.running);
  const isOpenElsewhere = running?.repoId === repoId && running.path === file.path;
  const { path } = file;

  const installed = (tools?.tools ?? []).filter((tool) => tool.isInstalled);
  const configured = tools?.configured ?? null;
  const toolEntries: MenuEntry[] = [
    ...(configured
      ? [
          {
            id: "tool-default",
            label: t("tool.configured", { tool: configured }),
            onSelect: () => void openInTool(repoId, path, null),
          },
        ]
      : []),
    ...installed
      .filter((tool) => tool.name !== configured)
      .map((tool) => ({
        id: `tool-${tool.name}`,
        label: tool.name,
        hint: tool.description,
        onSelect: () => void openInTool(repoId, path, tool.name),
      })),
  ];

  const menu = (): MenuEntry[] => [
    ...entries,
    { type: "label", id: "whole", label: t("file.whole") },
    ...sides.map(
      (side): MenuEntry => ({
        id: side,
        label: t("file.takeWhole", { name: names[side].short }),
        onSelect: () => void takeSide(repoId, [path], side, names[side].short),
      }),
    ),
    { id: "accept", label: t("file.accept"), onSelect: () => void acceptAsIs(repoId, [path]) },
    { id: "restore", label: t("file.restore"), onSelect: () => void restore(repoId, [path]) },
    { type: "separator", id: "before-tool" },
    {
      id: "tool",
      label: t("tool.open"),
      disabled: !isText || toolEntries.length === 0 || running !== null,
      hint: toolEntries.length === 0 ? t("tool.none") : undefined,
      children: isText && toolEntries.length > 0 && running === null ? toolEntries : undefined,
    },
  ];

  return (
    <>
      <PanelHeader
        title={<FilePath path={displayPath(path)} />}
        actions={
          <>
            {actions}
            <Menu
              align="end"
              trigger={
                <IconButton icon={EllipsisVertical} size="sm" label={t("file.menu")} tooltip={false} />
              }
              entries={menu}
            />
          </>
        }
      />
      {isOpenElsewhere && (
        <Banner
          className="border-line border-b"
          title={t("tool.running", { tool: running.tool ?? configured ?? formatCommand("mergetool") })}
          actions={
            <Button size="sm" onClick={() => void cancelOperation(running.opId)}>
              {t("tool.cancel")}
            </Button>
          }
        >
          {t("tool.runningHelp")}
        </Banner>
      )}
    </>
  );
}
