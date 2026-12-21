import { RefreshCw } from "lucide-react";
import { HealthLabel, recentContact, type ProfileAgent } from "./PhoneStatus";
import { sharingHealth, type HealthInstallation } from "./sharingHealth";
import { interval } from "./freshness";

type SharingPhone = HealthInstallation & {
  profiles?: ProfileAgent[];
  enrolled: boolean;
  revoked: boolean;
  last_contact?: number | null;
  last_seen?: number | null;
  capabilities: string[];
  management_report_at?: number | null;
  management?: null | {
    recovery_consent?: boolean;
    delivery?: { gps_access?: string | null; restart_allowed?: boolean } | null;
  };
};

export function gpsAccessLabel(access?: string | null) {
  switch (access) {
    case "background": return "GPS active with background permission";
    case "foreground": return "GPS active while the service runs. Restart requires opening Bungee.";
    case "start_restricted": return "Android blocked GPS startup. Bungee can retry.";
    case "needs_foreground_start": return "Paused · open Bungee to resume GPS";
    case "permission_denied": return "Grant precise location on the phone to resume GPS.";
    case "inactive_profile": return "GPS is collected by the active Android profile.";
    case "location_services_off": return "Paused · Android location services are off";
    case "provider_disabled": return "GPS unavailable. Check Android Location on the phone.";
    case "disabled": return "Automatic GPS sharing is off and will stay off.";
    case "paused": return "GPS paused";
    default: return "GPS access unknown";
  }
}

const date = (at?: number | null) => at ? new Date(at * 1000).toLocaleString() : "Not reported";

function Checkpoints({ phone }: { phone: HealthInstallation }) {
  const report = phone.management?.sharing_health;
  const last = phone.last_interruption;
  return <>
    <p>Last command check · {date(phone.last_poll ?? report?.last_poll_at)}<br />
      Previous completed cycle · {date(report?.last_cycle_at)}<br />
      {phone.management?.delivery && <>Last usable GPS fix · {date(phone.management.delivery.last_fix_at)}<br /></>}
      {phone.check_interval_s && <>Expected check-in · every {interval(phone.check_interval_s)}</>}
    </p>
    {report?.power_save && <p>Battery Saver was on at the last check.</p>}
    {report?.background_restricted && <p>Android restricted background work at the last check.</p>}
    {last && <p><strong>Last reported interruption · {last.manual ? "Manually stopped" : last.label}</strong>
      {last.manual && <>{last.label} </>}{last.at ? date(last.at) : `Time unknown · detected ${date(last.recorded_at)}`}
    </p>}
  </>;
}

export function SharingRecovery({ phone, busy, pending, now, onRecover, onHistory }: {
  phone?: SharingPhone;
  busy: boolean;
  now: number;
  pending: boolean;
  onRecover: () => void;
  onHistory: () => void;
}) {
  const blocked = !phone?.enrolled || phone.revoked ? "Pair a phone to use recovery."
    : phone.management?.recovery_consent === false ? "Approve Household commands in Bungee on the phone."
    : !phone.capabilities.includes("recover_sharing") || !phone.management?.recovery_consent
      ? "Update Bungee on the main phone and wait for a check-in with Household commands approved."
      : null;
  return <div className="sharing-recovery">
    <div id="sharing-recovery-details">
      {phone?.enrolled && <>
        <div className="sharing-title"><strong>{phone.profiles?.length ? "Main sharing health" : "Sharing health"}</strong>
          <HealthLabel phone={phone} now={now} />
        </div>
        <p>{sharingHealth(phone, now).detail}</p>
      </>}
      {phone?.management_report_at && <p>
        <strong>Last report · {date(phone.management_report_at)}</strong>
        {gpsAccessLabel(phone.management?.sharing_health?.gps_access ?? phone.management?.delivery?.gps_access)}
      </p>}
      {phone?.management?.delivery?.restart_allowed === false &&
        <p>To reconnect after a reboot, turn on Resume after restart on the phone.</p>}
      {phone?.enrolled && <details>
        <summary>Check-ins and recovery details</summary>
        <Checkpoints phone={phone} />
        {phone.profiles?.map(p => <div key={p.id}>
          <p><strong>{p.name} · <HealthLabel phone={p} now={now} /></strong>{sharingHealth(p, now).detail} {gpsAccessLabel(p.management?.sharing_health?.gps_access)}</p>
          <Checkpoints phone={p} />
        </div>)}
        <button type="button" className="history-link" onClick={onHistory}>View sharing history</button>
      </details>}
      <p>{blocked || (pending
        ? "Request queued. Check Recent commands for the phone’s response."
        : "Request a check-in and retry GPS if already allowed. Permissions stay unchanged.")}</p>
      {!blocked && phone && !recentContact(phone, now) && <p>Main phone offline. A request waits for the next check-in until it expires. If sharing stopped, open Bungee on the phone to resume.</p>}
    </div>
    <button className="primary" disabled={busy || pending || !!blocked} aria-describedby="sharing-recovery-details" onClick={onRecover}>
      <RefreshCw size={16} aria-hidden="true" /> Recover sharing
    </button>
  </div>;
}
