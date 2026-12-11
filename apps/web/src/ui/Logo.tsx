/** The Port mark: an open ring with a dot in the middle, in sage. */
export function LogoMark({ size = 40 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <path d="M41.7 6.8A27 27 0 1 1 22.3 6.8" fill="none" stroke="var(--color-accent)" strokeWidth="8" strokeLinecap="round" />
      <circle cx="32" cy="32" r="6.3" fill="var(--color-accent)" />
    </svg>
  );
}

/** Mark plus the word Port, for headers. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <span className="logo">
      <LogoMark size={size} />
      <span className="logo-word">Port</span>
    </span>
  );
}
