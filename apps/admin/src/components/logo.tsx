/** The Pplus mark: a bag-coloured tile with the P and the plus. */
export function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden>
      <rect width="32" height="32" rx="6" fill="var(--color-bag)" />
      <path d="M10 8h7.5a5.5 5.5 0 0 1 0 11H14v5h-4z" fill="var(--color-on-accent)" />
      <path d="M14 12v3h3.3a1.5 1.5 0 0 0 0-3z" fill="var(--color-bag)" />
      <path d="M18 19h3v-3h2v3h3v2h-3v3h-2v-3h-3z" fill="var(--color-on-accent)" />
    </svg>
  );
}
