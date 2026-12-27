import { cn } from "../utils";

export function BrandGlyph({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="16" fill="currentColor" opacity="0.14" />
      <path d="M16 19h13v8H16zM35 19h13v8H35zM25.5 36h13v8h-13z" fill="currentColor" />
      <path
        d="M22.5 27v4.2h19V27M32 31.2V36"
        stroke="var(--brand-accent, #e98a5f)"
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="16.5" cy="47" r="3.6" fill="var(--brand-mint, #6fb7a1)" />
      <circle cx="47.5" cy="47" r="3.6" fill="var(--brand-mint, #6fb7a1)" />
    </svg>
  );
}

export function Brand({ light = false, compact = false }: { light?: boolean; compact?: boolean }) {
  return (
    <div className={cn("brand", light && "brand-light", compact && "brand-compact")}>
      <span className="brand-glyph">
        <BrandGlyph size={compact ? 30 : 36} />
      </span>
      <span className="brand-copy">
        <strong>Traceboard</strong>
        {!compact ? <small>SCRUM PLAN VIEW</small> : null}
      </span>
    </div>
  );
}
