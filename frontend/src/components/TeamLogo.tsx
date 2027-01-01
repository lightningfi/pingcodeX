import type { BrandTeam } from "../teamBrand";
import { avatarTone, cn } from "../utils";

export function teamLogoInitials(name: string): string {
  const trimmed = (name || "").trim();
  if (!trimmed) return "?";
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2 && /^[A-Za-z0-9]/.test(words[0])) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return trimmed.slice(0, /^[A-Za-z0-9]/.test(trimmed) ? 2 : 1).toUpperCase();
}

/** Team logo: uploaded image when present, otherwise a deterministic initials badge. */
export function TeamLogo({
  team,
  size = 28,
  className,
}: {
  team: BrandTeam | null | undefined;
  size?: number;
  className?: string;
}) {
  if (!team) return null;
  if (team.has_logo) {
    return (
      <img
        className={cn("team-logo", className)}
        src={`/api/teams/${encodeURIComponent(team.id)}/logo?v=${team.logo_updated_at || 0}`}
        alt={`${team.name} 团队 Logo`}
        width={size}
        height={size}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className={cn("team-logo team-logo-fallback", avatarTone(team.id || team.name), className)}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(11, Math.round(size * 0.42)),
      }}
      aria-hidden="true"
    >
      {teamLogoInitials(team.name)}
    </span>
  );
}
