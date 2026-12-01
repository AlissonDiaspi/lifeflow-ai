import Link from 'next/link';
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/" className="brand" aria-label="LifeFlow, página inicial">
      <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect width="32" height="32" rx="10" fill="currentColor" />
        <path
          d="M9 10v8c0 3 2 5 5 5h8M15 9v8h8M21 9v3"
          stroke="var(--brand-mark-stroke, #fff)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {!compact && (
        <span>
          lifeflow<span className="brand-ai">AI</span>
        </span>
      )}
    </Link>
  );
}
