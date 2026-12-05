/** Connection & battery profile rules. The server sends the presets, limits and overrides;
 * these functions apply them the same way the phone does, so the dashboard can show one
 * effective configuration and notice when a phone reports something else. */
import { current, elapsed, type Freshness } from "./freshness.ts";

export const SETTING_KEYS = ["command_check_s", "gps_sample_s", "gps_upload_s", "status_s"] as const;
export type SettingKey = typeof SETTING_KEYS[number];
export type Intervals = Record<SettingKey, number>;
export type Source = "household" | "phone" | "lost_mode" | "haste" | "limit";
export type Rules = {
  presets: { profile: string; intervals: Intervals }[];
  limits: Record<SettingKey, { min: number; max: number }>;
  overrides: { haste_gps_sample_s: number; lost_command_check_s: number; lost_gps_upload_s: number; lost_status_s: number };
};
export type Settings = { profile: string; intervals: Intervals };
export type Resolved = { intervals: Intervals; sources: Record<SettingKey, Source> };
/** What a phone reports in its sync: the base it uses and the values it actually applies. */
export type Reported = { revision: number; source: "household" | "phone"; profile: string; effective: Intervals; sources: Record<SettingKey, Source>; reported_at: number };

export const SETTINGS: { key: SettingKey; label: string; help: string; steps: number[] }[] = [
  { key: "command_check_s", label: "Command check & status sync", help: "How often the phone connects to collect commands, lost mode and settings. Commands wait for the next check.", steps: [15, 30, 60, 120, 300, 600, 900, 1800] },
  { key: "gps_sample_s", label: "GPS sampling", help: "How often the phone listens for a GPS fix. Each attempt keeps the receiver on for up to 25 seconds, or a minute after a missed fix.", steps: [30, 60, 120, 300, 600, 900, 1800, 3600] },
  { key: "gps_upload_s", label: "Send new GPS fixes", help: "Longest wait before newly saved fixes are sent. Fixes stay queued on the phone in between.", steps: [15, 30, 60, 120, 300, 600, 900, 1800, 3600] },
  { key: "status_s", label: "Battery & status report", help: "Battery level and readiness when nothing else is being sent.", steps: [30, 60, 120, 300, 600, 900, 1800, 3600] },
];

export const PROFILE_LABELS: Record<string, string> = {
  responsive: "Responsive", standard: "Standard", battery_saver: "Battery saver", low_power: "Low power", custom: "Custom",
};
export const PROFILE_NOTES: Record<string, string> = {
  responsive: "Shortest intervals. Uses the most battery.",
  standard: "Bungee’s default.",
  battery_saver: "Fewer connections and GPS fixes. Commands can take up to a minute to arrive.",
  low_power: "Longest intervals. Commands, including lost mode, can take up to 5 minutes to arrive.",
  custom: "Choose each interval.",
};
export const SOURCE_LABELS: Record<Source, string> = {
  household: "this setting", phone: "set on the phone", lost_mode: "lost mode", haste: "haste", limit: "limited by command check",
};

export function duration(seconds: number) {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 360) / 10} h`;
}

/** Lost mode and haste only shorten intervals. Nothing can be sent more often than the phone connects. */
export function resolve(base: Intervals, baseSource: "household" | "phone", lostMode: boolean, haste: boolean, rules: Rules): Resolved {
  const intervals = { ...base };
  const sources = Object.fromEntries(SETTING_KEYS.map(key => [key, baseSource])) as Record<SettingKey, Source>;
  const cap = (key: SettingKey, value: number, source: Source) => {
    if (intervals[key] > value) { intervals[key] = value; sources[key] = source; }
  };
  if (lostMode) {
    cap("command_check_s", rules.overrides.lost_command_check_s, "lost_mode");
    cap("gps_upload_s", rules.overrides.lost_gps_upload_s, "lost_mode");
    cap("status_s", rules.overrides.lost_status_s, "lost_mode");
  }
  if (lostMode && haste) cap("gps_sample_s", rules.overrides.haste_gps_sample_s, "haste");
  for (const key of ["gps_upload_s", "status_s"] as const) {
    if (intervals[key] < intervals.command_check_s) { intervals[key] = intervals.command_check_s; sources[key] = "limit"; }
  }
  return { intervals, sources };
}

export function presetIntervals(profile: string, rules: Rules): Intervals | undefined {
  return rules.presets.find(p => p.profile === profile)?.intervals;
}

export function validCustom(intervals: Intervals, rules: Rules) {
  return SETTING_KEYS.every(key => Number.isInteger(intervals[key]) && intervals[key] >= rules.limits[key].min && intervals[key] <= rules.limits[key].max);
}

export type Agreement =
  | { state: "not_reported" }
  | { state: "phone"; profile: string }
  | { state: "waiting"; revision: number }
  | { state: "mismatch"; keys: SettingKey[] }
  | { state: "applied" };

/**
 * Checks that what a phone reports follows from the household setting and the overrides it
 * claims. A difference that no rule explains means two settings are competing.
 */
export function agreement(household: Settings, revision: number, reported: Reported | null | undefined, rules: Rules): Agreement {
  if (!reported) return { state: "not_reported" };
  if (reported.source === "phone") return { state: "phone", profile: reported.profile };
  if (reported.revision < revision) return { state: "waiting", revision };
  const lost = SETTING_KEYS.some(key => reported.sources[key] === "lost_mode" || reported.sources[key] === "haste");
  const haste = reported.sources.gps_sample_s === "haste";
  const expected = resolve(household.intervals, "household", lost, haste, rules);
  const keys = SETTING_KEYS.filter(key => expected.intervals[key] !== reported.effective[key]);
  return keys.length ? { state: "mismatch", keys } : { state: "applied" };
}

/** The first Android version code that reports its connection profile (Bungee 1.1.27). */
export const CONNECTION_PROFILE_CODE = 43;

export type ReportingInstallation = {
  last_contact?: number | null;
  last_seen?: number | null;
  management_report_at?: number | null;
  management?: null | { app_version_code?: number | null; connection_policy?: Reported | null };
  report_error?: string | null;
  report_error_at?: number | null;
} & Freshness;

/**
 * Why an installation has not reported a connection profile, from what the server knows about
 * its last report. A profile that is not running sends nothing, so an update installed in every
 * profile only shows once each profile has run the new app.
 */
export function notReported(p: ReportingInstallation, now: number): string {
  const ago = (at: number) => elapsed(Math.max(0, now - at));
  const lastReport = p.management_report_at;
  if (p.report_error && p.report_error_at != null && (lastReport == null || p.report_error_at >= lastReport)) {
    return `The server refused this profile’s last report ${ago(p.report_error_at)}: ${p.report_error}. Update Bungee in this profile and open it once.`;
  }
  if (lastReport == null) return "This profile has never sent a status report. Open Bungee in it and let it connect.";
  const code = p.management?.app_version_code;
  if (code == null || code < CONNECTION_PROFILE_CODE) {
    const app = code == null ? "an app from before version reporting" : `version code ${code}`;
    return `Its last report, ${ago(lastReport)}, came from ${app}, which predates connection profiles. If the update is installed, this profile has not run it yet: open Bungee in it once.`;
  }
  if (!current(p, now, p.last_contact ?? p.last_seen)) {
    return `No report since ${ago(lastReport)}. A profile that is not running cannot report; open Bungee in it to refresh.`;
  }
  return "Its reports leave out the connection profile. Open Bungee in this profile and check App updates.";
}
