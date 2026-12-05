/**
 * How long one installation's last check-in still counts as current. The server sends this from
 * the installation's own connection profile: two check-ins, never less than 90 seconds, so a phone
 * on a battery-saving profile does not look offline between check-ins.
 */
export type Freshness = { contact_window_s?: number | null; check_interval_s?: number | null };

export const MIN_WINDOW_SECONDS = 90;
export const contactWindow = (p?: Freshness | null) => Math.max(MIN_WINDOW_SECONDS, p?.contact_window_s ?? MIN_WINDOW_SECONDS);

/** Server times compared with the server's clock: pass `Date.now() / 1000 + skew` as `now`. */
export const current = (p: Freshness | null | undefined, now: number, at: number | null | undefined) =>
  at != null && now - at >= -5 && now - at < contactWindow(p);

export function elapsed(seconds: number) {
  if (seconds < 90) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} d ago`;
}

export function interval(seconds: number) {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 360) / 10} h`;
}
