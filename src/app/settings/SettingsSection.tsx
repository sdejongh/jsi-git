import type { ReactNode } from "react";

/** A titled block of a settings panel. Features use it too, so that all panels look alike. */
export function SettingsSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="mb-8 last:mb-0 compact:mb-5">
      <h3 className="font-semibold text-lg">{title}</h3>
      {description && <p className="mt-0.5 max-w-[62ch] text-pretty text-muted">{description}</p>}
      <div className="mt-3.5 compact:mt-2">{children}</div>
    </section>
  );
}
