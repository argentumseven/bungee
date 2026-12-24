import { current, elapsed, type Freshness } from "./freshness.ts";

/** One Bungee installation: a phone's main installation or one of its linked Android profiles. */
export type DiagnosticsInstallation = {
  id: string;
  enrolled?: boolean;
  revoked?: boolean;
  capabilities?: string[];
  last_contact?: number | null;
  last_seen?: number | null;
  management?: null | { recovery_consent?: boolean; app_version_code?: number | null };
} & Freshness;

export type Release = { version: string; code: number };

/**
 * Whether diagnostics can be requested from this installation, with the reason if not. When it
 * runs depends on which Android profile is in front (see profileQueue.ts): a request for a
 * background profile waits until that profile is active. Pass the server's clock as `now`.
 */
export function diagnosticsReadiness(p: DiagnosticsInstallation, now: number, release: Release): { ready: boolean; detail: string } {
  if (!p.enrolled || p.revoked) return { ready: false, detail: "Not paired." };
  if (p.capabilities?.includes("diagnostics")) return { ready: true, detail: "Location settings, connection, power, app version and recovery readiness." };
  const contact = p.last_contact ?? p.last_seen;
  if (!current(p, now, contact)) return { ready: false, detail: "Waiting for this installation to connect and report readiness." };
  if (p.management?.recovery_consent === false) return { ready: false, detail: "Approve recovery commands in Bungee in this Android profile." };
  if (p.management?.app_version_code != null && p.management.app_version_code < release.code) {
    return { ready: false, detail: `Out of date. Install Bungee ${release.version} in this Android profile to use diagnostics.` };
  }
  return { ready: false, detail: "Diagnostics readiness has not been reported. Open Bungee in this profile and let it connect." };
}

export type Check = { label: string; status: "ok" | "attention" | "info"; detail: string };

/** Counts phone and server checks together: an out-of-date app is an issue even when the phone found none. */
export const attentionCount = (...lists: (Check[] | null | undefined)[]) =>
  lists.reduce((total, list) => total + (list?.filter(check => check.status === "attention").length ?? 0), 0);

/** Why the server considers a saved report likely out of date. `at` is when the phone recorded a change. */
export type OutOfDate = { reason: string; at?: number | null };

const changes: Record<string, string> = {
  app_version: "Bungee's version on the phone has changed",
  android_version: "Android was updated",
  location_services_on: "Location was turned on",
  location_services_off: "Location was turned off",
  gps_provider_on: "Android's GPS provider was enabled",
  gps_provider_off: "Android's GPS provider was disabled",
  location_permission_restored: "Precise location permission was granted",
  location_permission_lost: "Precise location permission was removed",
  background_location_restored: "Background location permission was granted",
  background_location_lost: "Background location permission was removed",
  gps_on: "Automatic GPS sharing was turned on",
  gps_off: "Automatic GPS sharing was turned off",
  power_save_on: "Battery Saver turned on",
  power_save_off: "Battery Saver turned off",
};

export function outOfDateText(why: OutOfDate, ranAt: number, now: number) {
  if (why.reason === "age") return `The checks ran ${elapsed(now - ranAt)}. Battery, network and storage change within hours.`;
  const change = changes[why.reason] ?? "A setting on the phone has changed";
  return why.at == null ? `${change} since the checks ran.` : `${change} ${elapsed(now - why.at)}, after the checks ran.`;
}
