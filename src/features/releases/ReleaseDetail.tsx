import { ExternalLink, Tag } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, PanelHeader } from "@/components";
import { browse, Markdown, Person, useHosted, When } from "@/components/forge";
import { navigate, type ViewProps } from "@/extensions";
import { useTags } from "@/ipc/branch";
import { useViewSelection } from "@/stores/workspace";
import { keyOf, Marks, useReleases } from "./ReleaseList";

export default function ReleaseDetail({ repoId, viewId }: ViewProps) {
  const { t } = useTranslation("releases");
  const hosted = useHosted(repoId);
  const [[selected]] = useViewSelection(repoId, viewId);
  const { data } = useReleases(hosted);
  const tags = useTags(repoId).data;
  const release = data?.pages.flatMap((page) => page.items).find((item) => keyOf(item) === selected);
  if (!hosted || !release) return null;
  const { name, tagName, body, webUrl, author, publishedAt, createdAt } = release;
  const isHere = tags?.some((tag) => tag.name === tagName);
  return (
    <>
      <PanelHeader title={tagName} meta={<Marks release={release} />} />
      <div className="min-h-0 flex-1 overflow-auto p-pad">
        <h3 className="select-text break-words font-semibold text-lg">{name || tagName}</h3>
        <p className="mt-1.5 flex flex-wrap items-center gap-2.5 text-sm">
          {author && <Person user={author} />}
          <When date={publishedAt ?? createdAt} className="text-muted" />
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {webUrl && (
            <Button size="sm" icon={ExternalLink} onClick={() => void browse(webUrl)}>
              {t("forge:openInBrowser")}
            </Button>
          )}
          {isHere && (
            <Button size="sm" icon={Tag} onClick={() => navigate("tags", { name: tagName }, repoId)}>
              {t("showTag")}
            </Button>
          )}
        </div>
        <div className="mt-4 border-line border-t pt-4">
          {body.trim() ? (
            <Markdown
              text={body}
              base={(webUrl ?? hosted.account.webUrl).replace(/\/(-\/)?releases\/.*$/, "")}
            />
          ) : (
            <p className="text-muted italic">{t("noNotes")}</p>
          )}
        </div>
      </div>
    </>
  );
}
