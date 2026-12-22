/** The mark: a J drawn as a branch that joins another. */
export function Logo({ size = 40 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} fill="none" aria-hidden="true" className="shrink-0">
      <rect width="32" height="32" rx="8" className="fill-accent" />
      <g strokeWidth="2.8" strokeLinecap="round" className="stroke-accent-fg">
        <path d="M20.5 10.5v8.2a6 6 0 0 1-6 6h-1" />
        <path d="M20.5 16.5c-6 0-9-1.500-9-4.200" opacity=".55" />
      </g>
      <g className="fill-accent-fg">
        <circle cx="20.500" cy="8" r="3.200" />
        <circle cx="11" cy="24.700" r="2.800" />
        <circle cx="11.500" cy="9.500" r="2.800" className="fill-accent" />
        <circle cx="11.500" cy="9.500" r="2.800" opacity=".65" />
      </g>
    </svg>
  );
}
