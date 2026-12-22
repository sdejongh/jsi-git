import { GitCompareArrows } from "lucide-react";
import { openDialog } from "@/components";
import { defineFeature } from "@/extensions";
import { canCompare, useRebaseHistory } from "@/sequencer/rebases";
import { CompareDialog } from "./CompareDialog";
import { RebaseWatcher } from "./RebaseWatcher";
import { ResultBanner } from "./ResultBanner";

/** What a rebase changed, once it is over, however it was started: the comparison and the way back. */
export default defineFeature({
  id: "rebase-result",
  background: [RebaseWatcher],
  banners: [{ id: "rebase-result.banner", order: 40, component: ResultBanner }],
  commands: [
    {
      id: "rebase-result.compare",
      scope: "repo",
      title: "rebase-result:compare",
      keywords: ["rebase", "range-diff", "before", "after", "avant", "après"],
      icon: GitCompareArrows,
      when: ({ repo }) => canCompare(useRebaseHistory.getState().last[repo.id]),
      run: ({ repo }) => {
        const record = useRebaseHistory.getState().last[repo.id];
        if (canCompare(record)) return openDialog(<CompareDialog repoId={repo.id} record={record} />);
      },
    },
  ],
});
