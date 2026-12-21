import { useState } from 'react';
import { api } from './api';
import { ProfileCompanions } from './ProfileCompanions';
import { PairingError } from './PairingError';
import type { PhoneProfiles } from './PhoneStatus';

export function ProfileSetup({ phone, phones, invite }: { phone: PhoneProfiles; phones: PhoneProfiles[]; invite?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (phone.profiles_enabled && phone.profile_identity_confirmed) {
    return <ProfileCompanions phone={phone} phones={phones} invite={invite} />;
  }

  async function enableProfiles() {
    setBusy(true);
    setError("");
    try {
      // The saved device ID fixes the main installation. This is only a display label.
      await api(`/devices/${phone.id}/profiles/setup`, {
        method: "POST", body: JSON.stringify({ main_profile_name: "Main" }),
      });
      window.dispatchEvent(new Event("bungee:refresh"));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="panel care-card sandbox-opt-in" aria-label="Android profile setup">
    <div className="panel-heading"><h2>Android profiles on {phone.name}</h2></div>
    {phone.profiles_enabled
      ? <p className="notice" role="status">Open the paired Bungee app on {phone.name}. Once it checks in, you can add another profile.</p>
      : <>
        <p>The paired app stays in charge of battery, network status and shared controls. Each additional profile can contribute to the same GPS history while active.</p>
        {error && <PairingError message={error} />}
        <button type="button" className="primary" disabled={busy || !phone.enrolled} onClick={enableProfiles}>
          Enable Android profiles
        </button>
      </>}
  </section>;
}
