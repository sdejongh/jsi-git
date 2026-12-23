import { useInfiniteQuery } from "@tanstack/react-query";
import { BookMarked, GitFork, Lock, UserPlus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import type { RepoScope } from "@/bindings/forge/RepoScope";
import type { Repository } from "@/bindings/forge/Repository";
import { Banner, Button, EmptyState, SearchInput, Segmented, SkeletonRows, VirtualList } from "@/components";
import {
  AccountSelect,
  addressOf,
  ForgeProblem,
  hostOf,
  type Protocol,
  ProtocolField,
  useProtocol,
  useSettled,
  When,
} from "@/components/forge";
import { listRepositories, useAccounts } from "@/ipc/forge";
import { openAccount } from "./actions";
import { originOf, useAllowGit } from "./signIn";

/** In the dialog that clones: chooses the address among the repositories of an account. */
export default function CloneSource({ url, onChoose }: { url: string; onChoose: (url: string) => void }) {
  const { t } = useTranslation("forge");
  const { data: accounts } = useAccounts();
  const [source, setSource] = useState<"address" | "account">("address");
  if (!accounts) return null;
  if (accounts.length === 0) {
    return (
      <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted text-sm">
        <span className="min-w-0 flex-1 basis-60 text-pretty">{t("clone.noAccount")}</span>
        <Button size="sm" icon={UserPlus} onClick={() => void openAccount()}>
          {t("account.add")}
        </Button>
      </p>
    );
  }
  return (
    <>
      <Segmented
        label={t("clone.source")}
        value={source}
        onValueChange={setSource}
        options={[
          { value: "address", label: t("clone.address") },
          { value: "account", label: t("clone.account") },
        ]}
      />
      {source === "account" && <Browser accounts={accounts} url={url} onChoose={onChoose} />}
    </>
  );
}

function Browser({
  accounts,
  url,
  onChoose,
}: {
  accounts: ForgeAccountInfo[];
  url: string;
  onChoose: (url: string) => void;
}) {
  const { t } = useTranslation("forge");
  const [chosen, setChosen] = useState<string>();
  const account = accounts.find(({ id }) => id === chosen) ?? (accounts[0] as ForgeAccountInfo);
  const [text, setText] = useState("");
  const search = useSettled(text.trim());
  const [scope, setScope] = useState<RepoScope>("mine");
  const [protocol, setProtocol] = useProtocol();
  const [selected, setSelected] = useState<Repository | null>(null);
  const query = useInfiniteQuery({
    queryKey: ["forge", account.id, "repositories", scope, search],
    queryFn: ({ pageParam }) =>
      listRepositories(account.id, { scope, search: search || null, cursor: pageParam, perPage: null }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    staleTime: 60_000,
  });
  const choose = (repository: Repository, by: Protocol = protocol) => {
    setSelected(repository);
    onChoose(addressOf(repository, by));
  };
  const items = query.data?.pages.flatMap((page) => page.items);
  // The address can be changed by hand afterwards.
  const isCurrent = selected !== null && url === addressOf(selected, protocol);
  return (
    <div className="flex flex-col gap-3">
      <AccountSelect
        accounts={accounts}
        value={account.id}
        onChange={(id) => {
          setChosen(id);
          setSelected(null);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <SearchInput
          value={text}
          onValueChange={setText}
          label={t("clone.search")}
          className="min-w-0 flex-1 basis-52"
          // Enter would start the clone.
          onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
        />
        <Segmented<RepoScope>
          label={t("clone.scope")}
          value={scope}
          onValueChange={setScope}
          options={[
            { value: "mine", label: t("clone.mine") },
            { value: "all", label: t("clone.all") },
          ]}
        />
      </div>
      <div className="flex h-60 flex-col overflow-hidden rounded-control border border-line bg-raised">
        {!items ? (
          query.error ? (
            <ForgeProblem error={query.error} account={account} onRetry={() => void query.refetch()} />
          ) : (
            <SkeletonRows count={5} />
          )
        ) : (
          <VirtualList
            items={items}
            getKey={(repository) => repository.fullName}
            getText={(repository) => repository.repo.name}
            label={t("clone.repositories")}
            rowHeight={44}
            selectedKeys={isCurrent ? [selected.fullName] : []}
            onSelectionChange={([key]) => {
              const repository = items.find((item) => item.fullName === key);
              if (repository) choose(repository);
            }}
            onEndReached={() => query.hasNextPage && !query.isFetching && void query.fetchNextPage()}
            empty={
              <EmptyState
                icon={BookMarked}
                title={t(search ? "clone.noMatch" : "clone.empty")}
                className="p-4"
              />
            }
            renderRow={({ fullName, description, visibility, fork, updatedAt }) => (
              <span className="flex min-w-0 flex-1 items-center gap-2.5">
                {visibility === "public" ? (
                  <BookMarked className="size-icon shrink-0 text-subtle" aria-hidden />
                ) : (
                  <Lock
                    className="size-icon shrink-0 text-subtle"
                    aria-label={t(`visibility.${visibility}`)}
                  />
                )}
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium">{fullName}</span>
                    {fork && (
                      <GitFork className="size-3.5 shrink-0 text-subtle" aria-label={t("clone.fork")} />
                    )}
                  </span>
                  {description && <span className="block truncate text-muted text-sm">{description}</span>}
                </span>
                <When date={updatedAt} className="shrink-0 text-sm text-subtle" />
              </span>
            )}
          />
        )}
      </div>
      <ProtocolField
        account={account}
        protocol={protocol}
        onProtocol={(next) => {
          setProtocol(next);
          if (selected) choose(selected, next);
        }}
      />
      {protocol === "https" && (
        <SignInNotice
          accounts={accounts}
          account={account}
          isPublic={isCurrent && selected.visibility === "public"}
        />
      )}
    </div>
  );
}

/**
 * Said before cloning over HTTPS with an account whose token git does not use: git would ask for a
 * password, although the repository was chosen in the list of that account.
 */
function SignInNotice({
  accounts,
  account,
  isPublic,
}: {
  accounts: readonly ForgeAccountInfo[];
  account: ForgeAccountInfo;
  /** A public repository is cloned without signing in. */
  isPublic: boolean;
}) {
  const { t } = useTranslation("forge");
  const { allow, busy } = useAllowGit();
  if (account.useForGit || !account.hasToken) return null;
  // Git signs in to a server with one account only.
  const other = accounts.find((item) => item.useForGit && originOf(item.webUrl) === originOf(account.webUrl));
  const kind = other ? "other" : isPublic ? "public" : "ask";
  return (
    <Banner
      tone={isPublic ? "info" : "warning"}
      title={t(`signIn.${kind}`)}
      className="rounded-control"
      actions={
        <Button size="sm" loading={busy} onClick={() => void allow(account)}>
          {t("signIn.allow")}
        </Button>
      }
    >
      {t(`signIn.${kind}Help`, { host: hostOf(account.webUrl), login: other?.login })}
    </Banner>
  );
}
