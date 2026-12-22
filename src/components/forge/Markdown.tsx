import { ImageIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { cn } from "../cn";
import { hostOf } from "./platforms";
import { browse } from "./run";

/** The address behind a link, or null when it is not one to open in a browser. */
export function webAddress(href: string | undefined, base: string): string | null {
  if (!href || href.startsWith("#")) return null;
  try {
    const url = new URL(href, `${base.replace(/\/+$/, "")}/`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Not an <a>: nothing the author wrote can move this window to another page. */
function Link({ href, base, children }: { href: string | undefined; base: string; children: ReactNode }) {
  const address = webAddress(href, base);
  if (!address) return <span>{children}</span>;
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <a> would navigate this window
    <button
      type="button"
      role="link"
      title={address}
      onClick={() => void browse(address)}
      className="inline cursor-pointer select-text break-words text-left text-accent-text underline underline-offset-2 hover:no-underline"
    >
      {children}
    </button>
  );
}

/** Loading an image tells its server who reads, and when. The user decides. */
function Picture({ src, alt, base }: { src: string | undefined; alt: string | undefined; base: string }) {
  const { t } = useTranslation("forge");
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);
  const address = webAddress(src, base);
  if (!address) return <span className="text-muted">{alt}</span>;
  if (shown && !failed)
    return (
      <img
        src={address}
        alt={alt ?? ""}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="my-1 inline-block max-h-[70vh] max-w-full rounded-control"
      />
    );
  // Only https is allowed by the page, and private images need a session of the browser.
  const opens = failed || !address.startsWith("https:");
  return (
    <button
      type="button"
      title={address}
      onClick={() => (opens ? void browse(address) : setShown(true))}
      className="my-0.5 inline-flex max-w-full items-center gap-2 rounded-control border border-line bg-sunken px-2.5 py-1 text-left text-sm hover:bg-hover"
    >
      <ImageIcon className="size-icon shrink-0 text-subtle" aria-hidden />
      <span className="min-w-0 truncate">
        {alt ? <span className="font-medium">{alt} · </span> : null}
        <span className="text-muted">
          {t(opens ? "markdown.openImage" : "markdown.showImage", { host: hostOf(address) })}
        </span>
      </span>
    </button>
  );
}

const componentsFor = (base: string): Components => ({
  a: ({ href, children }) => (
    <Link href={href} base={base}>
      {children}
    </Link>
  ),
  img: ({ src, alt }) => <Picture src={typeof src === "string" ? src : undefined} alt={alt} base={base} />,
  h1: ({ children }) => <h4 className="mt-4 mb-1.5 font-semibold text-lg first:mt-0">{children}</h4>,
  h2: ({ children }) => <h5 className="mt-4 mb-1.5 font-semibold text-lg first:mt-0">{children}</h5>,
  h3: ({ children }) => <h6 className="mt-3 mb-1 font-semibold first:mt-0">{children}</h6>,
  h4: ({ children }) => <h6 className="mt-3 mb-1 font-semibold first:mt-0">{children}</h6>,
  h5: ({ children }) => <h6 className="mt-3 mb-1 font-medium first:mt-0">{children}</h6>,
  h6: ({ children }) => <h6 className="mt-3 mb-1 font-medium text-muted first:mt-0">{children}</h6>,
  p: ({ children }) => <p className="my-2 text-pretty first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children, className }) => (
    <ul className={cn("my-2 flex flex-col gap-1 pl-5", !className && "list-disc")}>{children}</ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="my-2 flex list-decimal flex-col gap-1 pl-6">
      {children}
    </ol>
  ),
  input: ({ checked }) => (
    <input type="checkbox" checked={checked} disabled readOnly className="mr-1.5 -ml-4 align-[-1px]" />
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-line-control/60 border-l-3 pl-3 text-muted">{children}</blockquote>
  ),
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-control bg-sunken p-2.5 text-sm [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  code: ({ children }) => <code className="rounded bg-sunken px-1 py-px text-[0.92em]">{children}</code>,
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="border-collapse text-sm [&_td]:border [&_td]:border-line [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-line [&_th]:bg-sunken [&_th]:px-2 [&_th]:py-1 [&_th]:text-left">
        {children}
      </table>
    </div>
  ),
  hr: () => <hr className="my-3 border-line" />,
});

export interface MarkdownProps {
  text: string;
  /** The page of the repository: where relative links start. */
  base: string;
  className?: string;
}

/**
 * Text written on a platform, by anyone: raw HTML is dropped, links open in the browser, and images wait
 * for the user.
 */
export function Markdown({ text, base, className }: MarkdownProps) {
  const [components, setComponents] = useState(() => ({ base, value: componentsFor(base) }));
  if (components.base !== base) setComponents({ base, value: componentsFor(base) });
  return (
    <div className={cn("min-w-0 max-w-[90ch] select-text break-words", className)}>
      <ReactMarkdown skipHtml remarkPlugins={[remarkGfm, remarkBreaks]} components={components.value}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
