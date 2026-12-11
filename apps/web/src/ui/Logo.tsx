/** The Port mark: a simple anchor (a port is a safe harbour) on a sage tile. */
export function LogoMark({ size = 40 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="18" fill="var(--color-accent)" />
      <g fill="none" stroke="var(--color-accent-ink)" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="32" cy="15.5" r="4.5" />
        <path d="M32 20v29M24 27.5h16M15 37.5c1.6 7.6 8.5 12.5 17 12.5s15.4-4.9 17-12.5M11.5 41l3.5-3.5 3.5 3.5M45.5 41l3.5-3.5 3.5 3.5" />
      </g>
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
