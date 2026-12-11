/** The Port mark: a P made of a stem and an open ring, on a sage tile. */
export function LogoMark({ size = 40 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="18" fill="var(--color-accent)" />
      <path d="M23 47V17h10a10 10 0 0 1 0 20h-10" fill="none" stroke="var(--color-accent-ink)" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="33" cy="27" r="2.6" fill="var(--color-accent-ink)" />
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
