import { useState } from "react";
import { Plus } from "lucide-react";
import QRCode from "qrcode";
import { api, ApiError } from "./api";
import { PairingError } from "./PairingError";
import { ConnectionBadge, type PhoneProfiles, type ProfileAgent } from "./PhoneStatus";

type Problem = {
  message: string;
  reconnect?: ProfileAgent;
  unused?: { id: string; label: string };
};

function allProfiles(phone: PhoneProfiles) {
  return [...(phone.profiles ?? []), ...(phone.profile_invitations ?? []), ...(phone.profile_archives ?? [])];
}

// Only the signed-in dashboard has these names. The server rechecks ownership on every action.
function keyConflict(phones: PhoneProfiles[], deviceId: string, key: string, reconnectId?: string): Problem | undefined {
  if (!key) return;
  for (const phone of phones) {
    const profile = allProfiles(phone).find(p => p.wg_public_key === key);
    const record = profile ?? (phone.wg_public_key === key ? phone : undefined);
    if (!record || record.id === reconnectId) continue;
    if (record.id === deviceId) {
      return { message: `This is the key for ${phone.main_profile_name || "the main profile"} on ${phone.name}. Open Bungee in the Android profile you’re adding and copy its own public key.` };
    }
    const label = profile ? `${profile.name} on ${phone.name}` : phone.name;
    if (profile && phone.id === deviceId && (profile.enrolled || profile.revoked)) {
      return { message: `This key is already saved for ${label}. Reconnect that profile to keep its history, or copy the key from a different Android profile.`, reconnect: profile };
    }
    if (record.revoked) {
      const action = profile && !phone.revoked ? "Manage Android profiles → Remove inactive keys" : "Remove inactive pairing";
      return { message: `This key is still saved for ${label}. In Pairing & history, select ${phone.name} and choose ${action} to release it before trying again.` };
    }
    if (!record.enrolled && (phone.id !== deviceId || reconnectId)) {
      const message = `An unused invitation for “${label}” reserves this key.`;
      return reconnectId
        ? { message: `${message} Cancel it in Pairing & history before reconnecting.` }
        : { message: `${message} Replacing it keeps saved history on the original record.`, unused: { id: record.id, label } };
    }
    if (record.enrolled) {
      return { message: `This key is paired with ${label}. Copy the key from the Android profile you’re adding, or open Pairing & history to manage the existing pairing.` };
    }
  }
}

export function ProfileCompanions({ phone, phones, invite }: {
  phone: PhoneProfiles;
  phones: PhoneProfiles[];
  invite?: boolean;
}) {
  const { id: deviceId, name: deviceName } = phone;
  const profiles = allProfiles(phone);
  const [formOpen, setFormOpen] = useState(!!invite);
  const [reconnect, setReconnect] = useState<ProfileAgent>();
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [invitation, setInvitation] = useState("");
  const [qr, setQr] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [notice, setNotice] = useState("");
  const atLimit = profiles.filter(p => !p.revoked).length >= 8;
  const reissue = !reconnect && phone.profile_invitations?.some(p => p.wg_public_key === key.trim());

  function clearResult() {
    setInvitation("");
    setQr("");
    setProblem(undefined);
    setNotice("");
  }

  function showForm(profile?: ProfileAgent, publicKey = "") {
    const pending = profile && !profile.enrolled && !profile.revoked;
    setReconnect(pending ? undefined : profile);
    setName(profile?.name ?? "");
    setKey(pending ? profile.wg_public_key ?? "" : publicKey);
    clearResult();
    setFormOpen(true);
    requestAnimationFrame(() => document.getElementById(profile ? "profile-key" : "profile-name")?.focus());
  }

  async function createInvitation(unused?: Problem["unused"]) {
    if (unused && !window.confirm(`Cancel the unused invitation for ${unused.label} and create one for ${name} on ${deviceName}? The old QR code will stop working. Saved history stays on its original record.`)) return;
    if (reconnect && !window.confirm(`Reconnect ${reconnect.name} on ${deviceName}? This disables any current connection immediately and keeps its saved history.`)) return;
    setBusy(true);
    clearResult();
    try {
      const result = await api(reconnect ? `/devices/${reconnect.id}/reconnect` : "/enrollments", {
        method: "POST",
        body: JSON.stringify({
          wg_public_key: key.trim(),
          ...(!reconnect && { name: name.trim(), primary_device_id: deviceId, cancel_invitation_id: unused?.id }),
        }),
      });
      const text = JSON.stringify(result);
      window.dispatchEvent(new Event("bungee:refresh"));
      try {
        setQr(await QRCode.toDataURL(text, { width: 320, margin: 2 }));
        requestAnimationFrame(() => document.getElementById("profile-result")?.scrollIntoView({ block: "nearest" }));
      } catch {
        setProblem({ message: "The invitation is ready. Copy the invitation text below because the QR code could not be drawn." });
      }
      setInvitation(text);
    } catch (e) {
      const conflict = !unused && e instanceof ApiError && [400, 409].includes(e.status)
        ? keyConflict(phones, deviceId, key.trim(), reconnect?.id) : undefined;
      setProblem(conflict ?? { message: (e as Error).message });
      window.dispatchEvent(new Event("bungee:refresh"));
    } finally { setBusy(false); }
  }

  async function changePairing(profile: ProfileAgent, action: "disconnect" | "revoke" | "archive" | "binding") {
    const scope = `Only ${profile.name} on ${deviceName} is affected.`;
    const messages = {
      disconnect: profile.enrolled ? `Disconnect ${profile.name} and keep its captures?` : `Cancel the invitation for ${profile.name}?`,
      revoke: `Revoke ${profile.name} and permanently erase its captures, events and command history?`,
      archive: `Remove the saved ${profile.name} record and its remaining captures?`,
      binding: `Remove inactive pairing keys for ${profile.name} and keep its saved records?`,
    };
    if (!window.confirm(`${messages[action]} ${scope}`)) return;
    const suffix = action === "revoke" ? "" : `/${action}`;
    setBusy(true);
    clearResult();
    try {
      await api(`/devices/${profile.id}${suffix}`, action === "disconnect" ? { method: "POST", body: "{}" } : { method: "DELETE" });
      setNotice({
        disconnect: profile.enrolled ? `${profile.name} disconnected. Its saved captures were kept.` : `Invitation canceled for ${profile.name}.`,
        revoke: `${profile.name} revoked and its saved data erased.`,
        archive: `${profile.name} removed.`,
        binding: `Inactive keys removed for ${profile.name}.`,
      }[action]);
      window.dispatchEvent(new Event("bungee:refresh"));
    } catch (e) { setProblem({ message: (e as Error).message }); }
    finally { setBusy(false); }
  }

  return <section className="panel care-card profile-companions" aria-label="Android profiles">
    <div className="panel-heading">
      <h2>Android profiles</h2>
      <button type="button" className="secondary" disabled={atLimit || busy} onClick={() => showForm()}><Plus size={15} /> Add Android profile</button>
    </div>
    {atLimit && <p className="fine">This phone has eight linked or invited profiles.</p>}
    {!formOpen && problem && <PairingError message={problem.message} />}
    {notice && <p className="notice" role="status">{notice}</p>}
    {formOpen && <div className="profile-setup">
      <h3>{reconnect ? `Reconnect ${reconnect.name}` : "Pair another Android profile"}</h3>
      <p className="fine">Each Android profile on {deviceName} has its own key. Open Bungee in the profile you’re {reconnect ? "reconnecting" : "adding"}, copy its WireGuard public key and scan the invitation there.</p>
      <form onSubmit={e => { e.preventDefault(); void createInvitation(); }}>
        <label htmlFor="profile-name">Profile name</label>
        <input id="profile-name" value={name} maxLength={60} required disabled={busy || !!reconnect} placeholder="Sandbox" onChange={e => { clearResult(); setName(e.target.value); }} />
        <label htmlFor="profile-key">Public key from that profile’s Bungee app</label>
        <input id="profile-key" value={key} required disabled={busy} autoComplete="off" spellCheck={false} onChange={e => { clearResult(); setKey(e.target.value); }} />
        {reissue && !invitation && !problem && <p className="fine">A new invitation for this key will invalidate the previous QR code and invitation text.</p>}
        {problem && <PairingError message={problem.message}>
          {problem.unused && <button type="button" onClick={() => void createInvitation(problem.unused)}>Replace unused invitation</button>}
          {problem.reconnect && <button type="button" onClick={() => showForm(problem.reconnect, key)}>Reconnect profile</button>}
        </PairingError>}
        <div className="profile-actions">
          <button className="primary" disabled={busy || (!reconnect && atLimit && !reissue)}>
            {reconnect ? "Create reconnect invitation" : "Create profile invitation"}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => { setFormOpen(false); clearResult(); }}>Close invitation setup</button>
        </div>
      </form>
      {invitation && <div className="profile-invitation">
        <p id="profile-result" className="notice" role="status">Profile invitation ready for {name} on {deviceName}. Scan it in that profile within ten minutes.</p>
        {qr && <img src={qr} alt={`Private pairing invitation for ${name}`} width={320} height={320} />}
        <label htmlFor="profile-invitation">Invitation text</label>
        <textarea id="profile-invitation" readOnly value={invitation} rows={4} />
        <button type="button" className="secondary" onClick={clearResult}>Hide invitation</button>
      </div>}
    </div>}
    {profiles.map(profile => <article className="profile-agent" key={profile.id}>
      <div className="panel-heading"><h3>{profile.name}</h3><ConnectionBadge phone={profile} /></div>
      {!profile.enrolled && !profile.revoked && <p className="fine">{profile.enrollment_state === "expired" ? "Invitation expired" : "Invitation pending"}</p>}
      <div className="profile-actions">
        {!profile.enrolled && !profile.revoked && <button type="button" className="secondary" disabled={busy} onClick={() => showForm(profile)}>Reissue profile invitation</button>}
        {!profile.revoked && <button type="button" className="secondary" disabled={busy} onClick={() => void changePairing(profile, "disconnect")}>
          {profile.enrolled ? "Disconnect profile · keep captures" : "Cancel profile invitation"}
        </button>}
        {profile.enrolled && !profile.revoked && <button type="button" className="danger-button" disabled={busy} onClick={() => void changePairing(profile, "revoke")}>Revoke profile &amp; erase data</button>}
        {(profile.revoked || profile.enrolled) && <button type="button" className="secondary" disabled={busy} onClick={() => showForm(profile)}>Reconnect profile</button>}
        {profile.revoked && profile.can_purge_binding && <button type="button" className="secondary" disabled={busy} onClick={() => void changePairing(profile, "binding")}>Remove inactive keys</button>}
        {profile.revoked && profile.binding_released && <button type="button" className="danger-button" disabled={busy} onClick={() => void changePairing(profile, "archive")}>Remove saved profile</button>}
      </div>
    </article>)}
  </section>;
}
