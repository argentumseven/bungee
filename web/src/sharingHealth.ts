import { contactWindow, current, type Freshness } from "./freshness.ts";

export type SharingReport = {
  last_poll_at?: number | null;
  last_cycle_at?: number | null;
  gps_access: string;
  queue_unavailable: boolean;
  connection_recovering: boolean;
  sampler_recovering: boolean;
  power_save?: boolean | null;
  background_restricted?: boolean | null;
};
export type Delivery = {
  gps_access?: string | null;
  restart_allowed?: boolean;
  last_fix_at?: number | null;
  fix_failures?: number | null;
};
export type HealthInstallation = Freshness & {
  enrolled?: boolean;
  revoked?: boolean;
  last_contact?: number | null;
  last_seen?: number | null;
  last_poll?: number | null;
  management_report_at?: number | null;
  report_error?: string | null;
  management?: { sharing_health?: SharingReport | null; delivery?: Delivery | null } | null;
  last_interruption?: { manual: boolean; label: string; at: number | null; recorded_at: number } | null;
};

/** Use server receipt times for reachability. A prior stop can only be uploaded after sharing resumes. */
export function sharingHealth(phone: HealthInstallation, now: number) {
  const unknown = (detail: string) => ({ label: "Unconfirmed", tone: "muted", detail });
  const partial = (detail: string) => ({ label: "Partially operational", tone: "warning", detail });
  if (phone.revoked || !phone.enrolled) return unknown("No active pairing.");
  const contact = phone.last_contact ?? phone.last_seen;
  if (!current(phone, now, contact))
    return { label: "Offline", tone: "danger", detail: "No recent contact. The cause is unknown until the phone reconnects." };
  const received = phone.management_report_at;
  const health = phone.management?.sharing_health;
  const delivery = phone.management?.delivery;
  if (phone.report_error) return partial("The server refused the latest report. Check the app and server versions.");
  if (received && !current(phone, now, received))
    return partial("The phone is reachable, but its sharing report is overdue.");
  if (phone.last_poll && !current(phone, now, phone.last_poll))
    return partial("Other traffic arrived, but the phone has stopped checking for commands.");
  const interval = phone.check_interval_s ?? 15;
  const late = Math.min(contactWindow(phone) - 1, interval + Math.max(15, Math.ceil(interval / 4)));
  if (contact != null && now - contact >= late)
    return { label: "Delayed check-in", tone: "warning", detail: "The expected check-in is late. Android may be delaying background work." };
  const access = health?.gps_access ?? delivery?.gps_access;
  if (access && !["background", "foreground", "inactive_profile", "disabled"].includes(access))
    return partial("Check-ins are reaching the server. Automatic GPS is paused.");
  if (health?.queue_unavailable) return partial("Saved GPS could not be read or uploaded. Check storage on the phone.");
  if (health?.connection_recovering || health?.sampler_recovering) {
    const component = health.connection_recovering && health.sampler_recovering ? "the connection and GPS sampler"
      : health.connection_recovering ? "the connection" : "the GPS sampler";
    return { label: "Recovering", tone: "accent", detail: `Bungee is retrying ${component}. The next completed cycle confirms recovery.` };
  }
  if (health?.background_restricted)
    return partial("Android restricts background work. Automatic restarts may need the app to be opened.");
  if ((access === "foreground" || access === "background") && (delivery?.fix_failures ?? 0) >= 5)
    return partial("GPS is running without a usable fix. Bungee will keep trying at a lower rate.");
  if (!health || !received) return unknown("Waiting for a health report from an updated app.");
  if (!health.last_cycle_at) return unknown("Waiting for the first completed cycle.");
  if (received - health.last_cycle_at > contactWindow(phone) + 120)
    return partial("The previous full check-in was late. Waiting for the next cycle.");
  return { label: "Healthy", tone: "green", detail: "Recent check-ins and the last completed cycle are on schedule." };
}
