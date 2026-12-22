/**
 * A plain reading of a diff. The real viewer is src/components/diff: swap this component for it, with the
 * same data.
 */
import { useTranslation } from "react-i18next";
import type { DiffHunk } from "@/bindings/DiffHunk";
import type { FileDiff } from "@/bindings/FileDiff";
import { cn } from "@/components";

const marks = { context: " ", added: "+", deleted: "-" };

export function Hunks({ hunks }: { hunks: readonly DiffHunk[] }) {
  return (
    <pre className="min-w-max select-text py-1 text-xs leading-relaxed">
      {hunks.map((hunk) => (
        <div key={`${hunk.oldStart}:${hunk.newStart}`}>
          <div className="bg-sunken px-3 text-muted">
            @@ -{hunk.oldStart},{hunk.oldCount} +{hunk.newStart},{hunk.newCount} @@ {hunk.heading}
          </div>
          {hunk.lines.map((line) => (
            <div
              key={`${line.oldLine}:${line.newLine}`}
              className={cn(
                "flex px-1",
                line.kind === "added" && "bg-added-soft",
                line.kind === "deleted" && "bg-removed-soft",
              )}
            >
              <span aria-hidden className="tabular w-9 shrink-0 select-none text-right text-subtle">
                {line.oldLine}
              </span>
              <span aria-hidden className="tabular w-9 shrink-0 select-none text-right text-subtle">
                {line.newLine}
              </span>
              <span className="w-5 shrink-0 text-center">{marks[line.kind]}</span>
              <span>{line.text}</span>
            </div>
          ))}
        </div>
      ))}
    </pre>
  );
}

export function SimpleDiff({ diff }: { diff: FileDiff | null }) {
  const { t } = useTranslation("history");
  const content = diff?.content;
  if (content?.type === "text") return <Hunks hunks={content.hunks} />;
  const key =
    content?.type === "binary"
      ? "diff.binary"
      : content?.type === "tooLarge"
        ? "diff.tooLarge"
        : content?.type === "submodule"
          ? "diff.submodule"
          : "diff.none";
  return <p className="p-pad text-muted">{t(key)}</p>;
}
