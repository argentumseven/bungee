import type { ReactNode } from "react";
import type { CameraReport } from "./cameraProtection";
import type { Reported } from "./connectionProfile";
import { current, elapsed, interval, type Freshness } from "./freshness.ts";
import type { Focus } from "./profileQueue.ts";
import { sharingHealth, type HealthInstallation } from "./sharingHealth.ts";

type ProfileManagement = {
  foreground_user?: boolean | null;
  recovery_consent?: boolean;
  app_version_code?: number | null;
  camera?: null | CameraReport;
  connection_policy?: Reported | null;
};

export type ProfileAgent = {
  id: string;
  name: string;
  wg_public_key?: string | null;
  enrolled: boolean;
  revoked: boolean;
  capabilities: string[];
  last_contact?: number | null;
  last_seen?: number | null;
  management_report_at?: number | null;
  duplicate_blocked_at?: number | null;
  binding_released?: boolean;
  can_purge_binding?: boolean;
  enrollment_state?: string;
  management?: ProfileManagement | null;
  /** Why this installation's newest report was refused, if it was. */
  report_error?: string | null;
  report_error_at?: number | null;
} & Freshness & HealthInstallation;

export type PhoneProfiles = HealthInstallation & Pick<ProfileAgent, "id" | "name" | "last_seen" | "last_contact" | "management" | "management_report_at" | "duplicate_blocked_at" | "contact_window_s" | "check_interval_s">
  & Partial<Pick<ProfileAgent, "enrolled" | "revoked" | "wg_public_key">> & {
  profiles_enabled?: boolean;
  main_profile_name?: string | null;
  profile_identity_confirmed?: boolean;
  profiles?: ProfileAgent[];
  profile_invitations?: ProfileAgent[];
  profile_archives?: ProfileAgent[];
  focus?: Focus;
  /** The installation that last reported its profile in front, kept while the phone is quiet. */
  last_active?: { id: string; at: number } | null;
};

type ConnectionRecord = Pick<PhoneProfiles, "enrolled" | "revoked" | "last_contact" | "last_seen" | "profiles" | "contact_window_s">;
const date = (at?: number | null) => at ? new Date(at * 1000).toLocaleString() : "Not reported yet";

/** Checked in within this installation's own window: two check-ins of its connection profile. */
export function recentContact(d: ConnectionRecord, now = Date.now() / 1000) {
  return current(d, now, d.last_contact ?? d.last_seen);
}

export function phoneConnection(phone: ConnectionRecord, now: number) {
  if (phone.revoked) return { tone: "disconnected", label: "Disconnected" };
  if (!phone.enrolled) return { tone: "neutral", label: "Awaiting pairing" };
  if (recentContact(phone, now) || phone.profiles?.some(p => recentContact(p, now))) {
    return { tone: "good", label: "Connected" };
  }
  return { tone: "lost", label: "No recent contact" };
}

export function ProfileDot({ phone, now }: { phone: ConnectionRecord; now: number }) {
  const state = phoneConnection(phone, now);
  return <span className={`profile-dot ${state.tone}`} title={state.label} aria-hidden="true" />;
}

export function ConnectionBadge({ phone, now = Date.now() / 1000 }: { phone: ConnectionRecord; now?: number }) {
  const state = phoneConnection(phone, now);
  return <span className={`connection-badge ${state.tone}`}><ProfileDot phone={phone} now={now} />{state.label}</span>;
}

export function HealthLabel({ phone, now }: { phone: HealthInstallation; now: number }) {
  const state = sharingHealth(phone, now);
  return <span className={`sharing-state sharing-state-${state.tone}`} title={state.detail}>{state.label}</span>;
}

export const profileName = (phone: PhoneProfiles, id: string) =>
  id === phone.id ? phone.main_profile_name || phone.name : [...(phone.profiles ?? []), ...(phone.profile_archives ?? [])].find(p => p.id === id)?.name;
/** The profile on screen, or while the phone is quiet the one that was last reported there. */
export function focusLabel(phone: PhoneProfiles, now: number) {
  if (phone.focus?.state === "active") return profileName(phone, phone.focus.id) ?? "Not reported yet";
  if (phone.focus?.state === "switching") return "Switching profiles";
  const last = phone.last_active;
  const name = last && profileName(phone, last.id);
  return name ? `${name} · last active ${elapsed(Math.max(0, now - last.at))}` : "Not reported yet";
}

/** How often the phone checks in and when it last did, so a long gap reads as normal. */
export function checkIns(phone: PhoneProfiles, now: number) {
  const contacts = [phone, ...(phone.profiles ?? [])].map(p => p.last_contact ?? p.last_seen).filter((at): at is number => at != null);
  const latest = contacts.length ? Math.max(...contacts) : null;
  const every = phone.check_interval_s ? `Every ${interval(phone.check_interval_s)}` : "";
  const last = latest == null ? "not yet" : elapsed(Math.max(0, now - latest));
  return every ? `${every} · last ${last}` : `Last ${last}`;
}

const lastCheckIn = (p: ProfileAgent | PhoneProfiles, now: number) => {
  const at = p.last_contact ?? p.last_seen;
  return at == null ? "No check-in yet" : `Last check-in ${elapsed(Math.max(0, now - at))}`;
};

function DuplicateNotice({ agents, now }: { agents: PhoneProfiles[]; now: number }) {
  const blocked = agents.filter(a => a.duplicate_blocked_at && now - a.duplicate_blocked_at < 86400);
  if (!blocked.length) return null;
  return <div className="duplicate-notice" role="status"><strong>Duplicate instance blocked</strong><span>A second instance tried to use the active pairing for {blocked.map(a => a.name).join(", ")}. Stop the duplicate or reconnect its pairing in Pairing &amp; history.</span></div>;
}

export function PhoneHeader({ phone, children, networkLabel, now }: {
  phone: PhoneProfiles & { telemetry?: null | { battery: number; charging: boolean } };
  children?: ReactNode;
  networkLabel?: string;
  now: number;
}) {
  const profiles = [phone, ...(phone.profiles ?? [])];
  const activeId = phone.focus?.state === "active" ? phone.focus.id : undefined;
  return <section className="panel phone-hero" aria-label="Overall phone status">
    <div className="phone-hero-heading">
      <div><span className="eyebrow">PHONE OVERVIEW</span><h2>{phone.name}</h2></div>
      <ConnectionBadge phone={phone} now={now} />
    </div>
    <dl className="phone-facts">
      <div><dt>Battery</dt><dd>{phone.telemetry ? `${phone.telemetry.battery}%${phone.telemetry.charging ? " · charging" : ""}` : "Not reported"}</dd></div>
      {phone.profiles_enabled ? <div><dt>Active Android profile</dt><dd>{focusLabel(phone, now)}</dd></div>
        : <div><dt>Last contact</dt><dd>{date(phone.last_contact ?? phone.last_seen)}</dd></div>}
      <div><dt>Check-ins</dt><dd>{checkIns(phone, now)}</dd></div>
      {!phone.profiles_enabled && <div><dt>Sharing health</dt><dd><HealthLabel phone={phone} now={now} /></dd></div>}
      {networkLabel && <div><dt>Last reported network</dt><dd>{networkLabel}</dd></div>}
      <div><dt>{phone.profiles_enabled ? "Main profile status received" : "Phone status received"}</dt><dd>{date(phone.last_seen)}</dd></div>
    </dl>
    {phone.profiles_enabled && <div className="phone-profile-list">
      <h3>Android profiles</h3>
      <ul aria-label="Android profile status">{profiles.map(profile => {
        const last = !activeId && phone.focus?.state !== "switching" && phone.last_active?.id === profile.id ? phone.last_active : null;
        const state = profile.id === activeId ? "Active"
          : phone.focus?.state === "switching" ? "Switching"
          : last ? `Last active · ${elapsed(Math.max(0, now - last.at))}`
          : activeId || (profile.management?.foreground_user === false && current(profile, now, profile.management_report_at))
          ? "Background" : "Not active";
        return <li key={profile.id}>
          <strong>{profileName(phone, profile.id)}{profile.id === phone.id && phone.main_profile_name !== "Main" && <small className="profile-role">Main</small>}
            <small className="profile-checkin">{lastCheckIn(profile, now)} · <HealthLabel phone={profile} now={now} /></small></strong>
          <span className={state === "Active" ? "profile-active" : "profile-focus-state"}>{state}</span>
          <ConnectionBadge phone={{ ...profile, profiles: undefined }} now={now} />
        </li>;
      })}</ul>
    </div>}
    <DuplicateNotice agents={profiles} now={now} />
    {children}
  </section>;
}
