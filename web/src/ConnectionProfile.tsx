import { useEffect, useState } from "react";
import { BatteryMedium } from "lucide-react";
import { api } from "./api";
import {
  PROFILE_LABELS, PROFILE_NOTES, SETTINGS, SOURCE_LABELS, agreement, duration, presetIntervals, resolve, validCustom,
  type Intervals, type Reported, type Rules, type Settings,
} from "./connectionProfile";

type Saved = Rules & { revision: number; settings: Settings };
type Installation = { id: string; name: string; enrolled?: boolean; revoked?: boolean; management?: null | { connection_policy?: Reported | null } };

/**
 * The household's connection & battery profile, beside lost mode and haste. Haste and lost mode
 * shorten some intervals while active; a profile chosen on the phone replaces this setting there.
 */
export function ConnectionProfileCard({ phoneId, installations, lostMode, haste }: {
  phoneId: string;
  /** The main installation first, then linked profiles. Names are display names. */
  installations: Installation[];
  /** The saved household request; the phone applies each with its own local consent. */
  lostMode: boolean;
  haste: boolean;
}) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    api<Saved>(`/devices/${encodeURIComponent(phoneId)}/connection`, { signal: abort.signal })
      .then(data => { setSaved(data); setDraft(data.settings); })
      .catch(e => { if (!abort.signal.aborted) setError((e as Error).message); });
    return () => abort.abort();
  }, [phoneId]);
  if (!saved || !draft) return <section className="panel care-card connection-profile" aria-label="Connection & battery">{error ? <p className="error" role="alert">{error}</p> : <p>Loading connection profile…</p>}</section>;

  const rules: Rules = saved;
  const base: Intervals = draft.profile === "custom" ? draft.intervals : presetIntervals(draft.profile, rules) ?? saved.settings.intervals;
  const normal = resolve(base, "household", false, false, rules);
  const lost = resolve(base, "household", true, haste, rules);
  const changed = draft.profile !== saved.settings.profile || (draft.profile === "custom" && JSON.stringify(draft.intervals) !== JSON.stringify(saved.settings.intervals));
  const valid = draft.profile !== "custom" || validCustom(draft.intervals, rules);
  const main = installations[0]?.management?.connection_policy;

  async function save() {
    if (!draft) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api<{ revision: number; settings: Settings }>(`/devices/${encodeURIComponent(phoneId)}/connection`, {
        method: "POST",
        body: JSON.stringify({ expected_revision: saved!.revision, settings: draft.profile === "custom" ? draft : { profile: draft.profile, intervals: base } }),
      });
      setSaved(old => old ? { ...old, ...result } : old);
      setDraft(result.settings);
      setNotice("Saved. The phone applies it at its next command check and reports the values it uses.");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="panel care-card connection-profile" aria-labelledby="connection-heading">
    <div className="panel-heading">
      <h2 id="connection-heading"><BatteryMedium size={18} /> Connection &amp; battery</h2>
      <span className="map-badge">REVISION {saved.revision}</span>
    </div>
    <p className="fine">How often this phone checks in, samples GPS and reports. Longer intervals save battery, and commands take longer to arrive. Every Android profile on the phone follows this setting unless a profile is chosen on the phone itself.</p>
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="care-notice" role="status">{notice}</p>}
    <fieldset className="connection-presets">
      <legend>Profile</legend>
      {[...rules.presets.map(p => p.profile), "custom"].map(profile => <div key={profile} className={`connection-option${draft.profile === profile ? " selected" : ""}`}>
        {/* The note describes the choice; only the profile name labels it. */}
        <label>
          <input type="radio" name="connection-profile" value={profile} checked={draft.profile === profile} disabled={busy} aria-describedby={`connection-note-${profile}`}
            onChange={() => setDraft({ profile, intervals: profile === "custom" ? base : presetIntervals(profile, rules)! })} />
          <strong>{PROFILE_LABELS[profile] ?? profile}</strong>
        </label>
        <small id={`connection-note-${profile}`}>{profile === "custom" ? PROFILE_NOTES.custom
          : `${PROFILE_NOTES[profile] ?? ""} Commands every ${duration(presetIntervals(profile, rules)!.command_check_s)}, GPS every ${duration(presetIntervals(profile, rules)!.gps_sample_s)}.`}</small>
      </div>)}
    </fieldset>
    {draft.profile === "custom" && <div className="connection-custom">
      {SETTINGS.map(setting => {
        const limit = rules.limits[setting.key];
        const steps = setting.steps.filter(v => v >= limit.min && v <= limit.max);
        const value = draft.intervals[setting.key];
        return <label key={setting.key}>{setting.label}
          <select value={value} disabled={busy} onChange={e => setDraft({ profile: "custom", intervals: { ...draft.intervals, [setting.key]: Number(e.target.value) } })}>
            {!steps.includes(value) && <option value={value}>{duration(value)}</option>}
            {steps.map(v => <option key={v} value={v}>{duration(v)}</option>)}
          </select>
          <small>{setting.help}</small>
        </label>;
      })}
    </div>}
    <div className="connection-table" role="table" aria-label="Effective connection intervals">
      <div role="row" className="connection-row heading">
        <span role="columnheader">Setting</span>
        <span role="columnheader">Normally</span>
        <span role="columnheader">While lost mode is on{haste ? " (with haste)" : ""}</span>
        <span role="columnheader">{installations[0]?.name ?? "Phone"} reports</span>
      </div>
      {SETTINGS.map(setting => <div role="row" className="connection-row" key={setting.key}>
        <span role="rowheader">{setting.label}</span>
        <span role="cell">{duration(normal.intervals[setting.key])}{normal.sources[setting.key] === "limit" && <small>{SOURCE_LABELS.limit}</small>}</span>
        <span role="cell" className={lost.sources[setting.key] === "lost_mode" || lost.sources[setting.key] === "haste" ? "overridden" : undefined}>
          {duration(lost.intervals[setting.key])}
          {lost.sources[setting.key] !== "household" && <small>{SOURCE_LABELS[lost.sources[setting.key]]}</small>}
        </span>
        <span role="cell">{main ? <>{duration(main.effective[setting.key])}<small>{SOURCE_LABELS[main.sources[setting.key]] ?? main.sources[setting.key]}</small></> : "Not reported"}</span>
      </div>)}
      <div role="row" className="connection-row fixed">
        <span role="rowheader">Emergency stop check</span>
        <span role="cell">Every 2 s while an alarm, message, lost mode or remote action is active</span>
        <span role="cell">Every 2 s</span>
        <span role="cell">Not adjustable</span>
      </div>
    </div>
    <p className="fine">{lostMode
      ? `Lost mode is requested for this phone${haste ? " with haste" : ""}. The lost-mode column applies once the phone collects it and has local recovery consent.`
      : "Lost mode and haste only shorten intervals, and only while active. Haste samples GPS every 10 seconds."} A phone collects a new profile, lost mode or command at its next command check.</p>
    <ul className="connection-agreement" aria-label="Connection profile reported by each installation">
      {installations.filter(p => p.enrolled && !p.revoked).map(p => {
        const state = agreement(saved.settings, saved.revision, p.management?.connection_policy, rules);
        const text = state.state === "not_reported" ? "Not reported. Update Bungee in this profile to use connection profiles; it keeps its built-in intervals."
          : state.state === "phone" ? `Uses ${PROFILE_LABELS[state.profile] ?? state.profile}, chosen on the phone. This household setting is not in use there; change it in Bungee on the phone.`
          : state.state === "waiting" ? `Waiting for the phone to apply revision ${state.revision}.`
          : state.state === "mismatch" ? `Reports different values for ${state.keys.map(key => SETTINGS.find(s => s.key === key)!.label.toLowerCase()).join(", ")} than this setting and its overrides allow. Open Bungee on the phone and check for an update.`
          : "Applied as shown.";
        return <li key={p.id} className={state.state === "applied" ? "ok" : state.state === "mismatch" ? "attention" : undefined}>
          <strong>{p.name}</strong><span>{text}</span>
        </li>;
      })}
    </ul>
    <button type="button" className="primary" disabled={busy || !changed || !valid} onClick={() => void save()}>Save connection profile</button>
    {!valid && <p className="error">Choose intervals within the listed range.</p>}
  </section>;
}
