import type { FormEvent, ReactNode } from "react";
import { Explain } from "@/components";

/** A page with one thing to do. */
export function Form({
  help,
  onSubmit,
  footer,
  children,
}: {
  help: string;
  onSubmit: () => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <form
      className="min-h-0 flex-1 overflow-y-auto p-pad"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="mx-auto flex max-w-[720px] flex-col gap-4 compact:gap-3">
        <Explain>{help}</Explain>
        {children}
        <div className="flex flex-wrap items-center gap-2 pb-2">{footer}</div>
      </div>
    </form>
  );
}
