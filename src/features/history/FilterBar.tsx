import { ListFilter, X } from "lucide-react";
import { Popover } from "radix-ui";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, cn, Field, IconButton, Input, SearchInput, Segmented } from "@/components";
import { useBranches } from "@/ipc/branch";
import { useShortlog } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { activeFilters } from "./query";
import { useFilters, useHistory } from "./store";

export const searchInputId = "history-search";

/** Searching messages is the common case: it is always in sight. */
export function SearchRow({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("history");
  const { text } = useFilters(repoId);
  const setFilters = useHistory((state) => state.setFilters);
  return (
    <div className="shrink-0 border-line border-b px-pad py-2 compact:px-1.5 compact:py-1">
      <SearchInput
        id={searchInputId}
        value={text}
        onValueChange={(value) => setFilters(repoId, { text: value })}
        label={t("filters.search")}
      />
    </div>
  );
}

export function FilterButton({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("history");
  const count = activeFilters(useFilters(repoId)).length;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <IconButton
          icon={ListFilter}
          size="sm"
          label={count > 0 ? t("filters.titleCount", { count }) : t("filters.title")}
          pressed={count > 0}
          tooltip={false}
          title={t("filters.title")}
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={t("filters.title")}
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-40 flex max-h-(--radix-popover-content-available-height) w-80 animate-[pop-in_120ms_ease-out] flex-col gap-3 overflow-y-auto rounded-panel border border-line bg-raised p-3.5 shadow-raised outline-none compact:gap-2 compact:p-2.5"
        >
          <FilterForm repoId={repoId} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function FilterForm({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("history");
  const filters = useFilters(repoId);
  const setFilters = useHistory((state) => state.setFilters);
  const clearFilters = useHistory((state) => state.clearFilters);
  const authors = useShortlog(repoId, {}).data ?? [];
  const branches = useBranches(repoId).data ?? [];
  const listId = useId();
  return (
    <>
      <Field label={t("filters.author")}>
        <Input
          list={listId}
          value={filters.author}
          onChange={(event) => setFilters(repoId, { author: event.target.value })}
        />
      </Field>
      <datalist id={listId}>
        {authors.map((author) => (
          <option key={author.email} value={author.name} />
        ))}
      </datalist>
      <div className="flex gap-2">
        {(["since", "until"] as const).map((key) => (
          <Field key={key} label={t(`filters.${key}`)} className="min-w-0 flex-1">
            <Input
              type="date"
              value={filters[key]}
              onChange={(event) => setFilters(repoId, { [key]: event.target.value })}
            />
          </Field>
        ))}
      </div>
      <Field label={t("filters.path")} help={t("filters.pathHelp")}>
        <Input
          mono
          value={filters.path}
          onChange={(event) => setFilters(repoId, { path: event.target.value })}
        />
      </Field>
      <Field label={t("filters.content")} help={t(`filters.${filters.contentMode}Help`)}>
        <Input
          mono
          value={filters.content}
          onChange={(event) => setFilters(repoId, { content: event.target.value })}
        />
      </Field>
      <Segmented
        label={t("filters.contentMode")}
        value={filters.contentMode}
        onValueChange={(contentMode) => setFilters(repoId, { contentMode })}
        options={[
          { value: "occurrences", label: t("filters.occurrences") },
          { value: "changedLines", label: t("filters.changedLines") },
        ]}
      />
      {branches.length > 0 && (
        <fieldset className="min-w-0">
          <legend className="mb-1 font-medium">{t("filters.branches")}</legend>
          <div className="flex max-h-32 flex-col gap-1 overflow-y-auto rounded-control border border-line p-2">
            {branches.map((branch) => (
              <Checkbox
                key={branch.fullName}
                label={<span className="block truncate">{branch.name}</span>}
                checked={filters.branches.includes(branch.fullName)}
                onCheckedChange={(checked) =>
                  setFilters(repoId, {
                    branches: checked
                      ? [...filters.branches, branch.fullName]
                      : filters.branches.filter((name) => name !== branch.fullName),
                  })
                }
              />
            ))}
          </div>
        </fieldset>
      )}
      <Checkbox
        label={t("filters.firstParent")}
        help={t("filters.firstParentHelp")}
        checked={filters.firstParent}
        onCheckedChange={(firstParent) => setFilters(repoId, { firstParent })}
      />
      <Checkbox
        label={t("filters.noMerges")}
        checked={filters.noMerges}
        onCheckedChange={(noMerges) => setFilters(repoId, { noMerges })}
      />
      <Button size="sm" onClick={() => clearFilters(repoId)} disabled={activeFilters(filters).length === 0}>
        {t("filters.clear")}
      </Button>
    </>
  );
}

function Chip({ children, onRemove, label }: { children: ReactNode; onRemove: () => void; label: string }) {
  return (
    <li className="flex min-w-0 max-w-full items-center gap-1 rounded-full border border-line-control/60 bg-raised py-px pr-1 pl-2 text-xs">
      <span className="truncate">{children}</span>
      <button
        type="button"
        aria-label={label}
        onClick={onRemove}
        className="rounded-full p-0.5 hover:bg-hover"
      >
        <X className="size-3" aria-hidden />
      </button>
    </li>
  );
}

/** What narrows the list, each removable on its own. */
export function FilterChips({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("history");
  const active = activeFilters(useFilters(repoId));
  const setFilters = useHistory((state) => state.setFilters);
  const clearFilters = useHistory((state) => state.clearFilters);
  if (active.length === 0) return null;
  return (
    <div className="flex shrink-0 items-start gap-2 border-line border-b px-pad py-1.5 compact:px-1.5 compact:py-1">
      <ul aria-label={t("filters.active")} className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {active.map(({ key, value, reset }) => {
          const name = t(`filters.chip.${key}`);
          return (
            <Chip key={key} label={t("filters.remove", { name })} onRemove={() => setFilters(repoId, reset)}>
              <span className={cn(value !== "" && "text-muted")}>{name}</span>
              {value !== "" && <span className="ml-1 font-medium">{value}</span>}
            </Chip>
          );
        })}
      </ul>
      {active.length > 1 && (
        <button
          type="button"
          className="shrink-0 text-accent-text text-xs hover:underline"
          onClick={() => clearFilters(repoId)}
        >
          {t("filters.clear")}
        </button>
      )}
    </div>
  );
}
