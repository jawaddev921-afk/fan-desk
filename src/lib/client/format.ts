export const ago = (t: number | null): string => {
  if (!t) return "";
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

/** Up to two letters or digits from the first words of a name. Emoji and symbols are skipped (a plain `w[0]` would cut an emoji in half). */
export const initials = (n: string | null | undefined): string =>
  String(n || "?")
    .replace(/^@/, "")
    .split(/\s+/)
    .map((w) => /[\p{L}\p{N}]/u.exec(w)?.[0] ?? "")
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";

/** One of six avatar colours, the same for the same key every time. */
export const avatarTone = (key: string): number => [...key].reduce((h, c) => h + c.charCodeAt(0), 0) % 6;

/** $28, $1,234, $21.30: cents only when there are any. */
export const money = (n: number | string): string => {
  const v = Number(n);
  return `$${v.toLocaleString("en-US", Number.isInteger(v) ? undefined : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** Dec 23, 2026, or `none` when there is no date. */
export const day = (t: number | string | null | undefined, none = "–"): string => (t ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : none);
