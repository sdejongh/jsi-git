import { useEffect } from "react";
import { reportError } from "@/extensions/actions";
import { useAppInfo } from "@/ipc/app";
import { subscribe } from "@/ipc/events";

let reported = false;

/** Shows what went wrong outside any action: at startup, or in the background. */
export function ProblemReporter() {
  const problems = useAppInfo().data?.problems;
  useEffect(() => {
    if (!problems || reported) return;
    reported = true;
    for (const problem of problems) reportError(problem);
  }, [problems]);
  useEffect(() => subscribe("app:problem", ({ error }) => reportError(error)), []);
  return null;
}
