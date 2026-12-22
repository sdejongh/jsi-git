import type { ExpectedRef } from "@/bindings/ExpectedRef";
import type { InspectedRef } from "@/bindings/InspectedRef";
import type { ObjectActor } from "@/bindings/ObjectActor";
import { nameProblem } from "@/components/refs";

/** Whether a full name of a ref can exist. */
export const isRefName = (name: string) =>
  name.startsWith("refs/") && name.split("/").length > 2 && nameProblem(name, []) === null;

/** Refuses the change if someone else moved the ref in the meantime. */
export const expectedOf = (ref: InspectedRef | null): ExpectedRef =>
  ref ? { type: "at", oid: ref.oid } : { type: "absent" };

/** `40000` is a folder, `160000` a submodule: git only knows a few modes. */
export const modes: Record<string, string> = {
  "040000": "folder",
  "100644": "file",
  "100755": "program",
  "120000": "link",
  "160000": "submodule",
};

/** The date where the person was, as recorded with the object. */
export function actorDate({ time, offset }: ObjectActor, language: string): string {
  const [, sign = "+", hours = "0", minutes = "0"] = /^([+-])(\d\d)(\d\d)$/.exec(offset) ?? [];
  const shift = (Number(hours) * 60 + Number(minutes)) * (sign === "-" ? -1 : 1);
  const date = new Date((time + shift * 60) * 1000);
  const text = date.toLocaleString(language, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" });
  return `${text} ${offset}`;
}
