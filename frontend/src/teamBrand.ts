import { useEffect, useState } from "react";

export interface BrandTeam {
  id: string;
  name: string;
  has_logo?: boolean;
  logo_updated_at?: number;
}

let overrideTeam: BrandTeam | null = null;
const listeners = new Set<() => void>();

export function setBrandOverrideTeam(team: BrandTeam | null): void {
  const next = team
    ? {
        id: team.id,
        name: team.name,
        has_logo: Boolean(team.has_logo),
        logo_updated_at: Number(team.logo_updated_at || 0),
      }
    : null;
  const same =
    (next === null && overrideTeam === null) ||
    (next !== null &&
      overrideTeam !== null &&
      next.id === overrideTeam.id &&
      next.name === overrideTeam.name &&
      Boolean(next.has_logo) === Boolean(overrideTeam.has_logo) &&
      next.logo_updated_at === overrideTeam.logo_updated_at);
  if (same) return;
  overrideTeam = next;
  listeners.forEach((listener) => listener());
}

export function useBrandOverrideTeam(): BrandTeam | null {
  const [value, setValue] = useState<BrandTeam | null>(overrideTeam);
  useEffect(() => {
    const listener = () => setValue(overrideTeam);
    listeners.add(listener);
    listener();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return value;
}
