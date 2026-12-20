import { RefreshCw } from "lucide-react";
import { recentContact } from "./PhoneStatus";

type SharingPhone = {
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

export function SharingRecovery({ phone, busy, pending, now, onRecover }: {
  phone?: SharingPhone;
  busy: boolean;
  now: number;
  pending: boolean;
  onRecover: () => void;
}) {
  const blocked = !phone?.enrolled || phone.revoked ? "Pair a phone to use recovery."
    : phone.management?.recovery_consent === false ? "Approve Household commands in Bungee on the phone."
    : !phone.capabilities.includes("recover_sharing") || !phone.management?.recovery_consent
      ? "Update Bungee on the main phone and wait for a check-in with Household commands approved."
      : null;
  return <div className="sharing-recovery">
    <div id="sharing-recovery-details">
      {phone?.management_report_at && <p>
        <strong>Last report · {new Date(phone.management_report_at * 1000).toLocaleString()}</strong>
        {gpsAccessLabel(phone.management?.delivery?.gps_access)}
      </p>}
      {phone?.management?.delivery?.restart_allowed === false &&
        <p>To reconnect after a reboot, turn on Resume after restart on the phone.</p>}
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
