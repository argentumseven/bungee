import { useEffect, useState } from "react";
import { BatteryMedium } from "lucide-react";
import { api } from "./api";
import {
  PROFILE_LABELS, PROFILE_NOTES, SETTINGS, SOURCE_LABELS, agreement, duration, notReported, presetIntervals, resolve, validCustom,
  type Intervals, type Reported, type ReportingInstallation, type Rules, type Settings,
} from "./connectionProfile";

type Saved = Rules & { revision: number; settings: Settings };
type Installation = ReportingInstallation & { id: string; name: string; enrolled?: boolean; revoked?: boolean };
type Column = "normal" | "lost" | "haste";

/**
 * The household's connection & battery profile, beside lost mode and haste. Haste and lost mode
 * shorten some intervals while active; a profile chosen on the phone replaces this setting there.
 */
export function ConnectionProfileCard({ phoneId, installations, lostMode, haste, now }: {
  phoneId: string;
  /** The main installation first, then linked profiles. Names are display names. */
  installations: Installation[];
  /** The saved household request; the phone applies each with its own local consent. */
  lostMode: boolean;
  haste: boolean;
  /** The server's clock, in seconds. */
  now: number;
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
  const columns: { key: Column; label: string; values: ReturnType<typeof resolve> }[] = [
    { key: "normal", label: "Normally", values: resolve(base, "household", false, false, rules) },
    { key: "lost", label: "Lost mode", values: resolve(base, "household", true, false, rules) },
    { key: "haste", label: "Lost mode + haste", values: resolve(base, "household", true, true, rules) },
  ];
  const changed = draft.profile !== saved.settings.profile || (draft.profile === "custom" && JSON.stringify(draft.intervals) !== JSON.stringify(saved.settings.intervals));
  const valid = draft.profile !== "custom" || validCustom(draft.intervals, rules);
  const main = installations[0]?.management?.connection_policy;
  // What the main installation reports it applies; until it reports, what this server requests.
  const reportedColumn: Column | undefined = main?.source === "household"
    ? main.sources.gps_sample_s === "haste" ? "haste" : Object.values(main.sources).includes("lost_mode") ? "lost" : "normal"
    : undefined;
  const inEffect: Column | undefined = main ? reportedColumn : lostMode ? haste ? "haste" : "lost" : "normal";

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
        {columns.map(c => <span role="columnheader" key={c.key} className={c.key === inEffect ? "in-effect" : undefined}>
          {c.label}{c.key === inEffect && <small>{main ? "In effect" : "Requested"}</small>}
        </span>)}
        <span role="columnheader">{installations[0]?.name ?? "Phone"} reports</span>
      </div>
      {SETTINGS.map(setting => <div role="row" className="connection-row" key={setting.key}>
        <span role="rowheader">{setting.label}</span>
        {columns.map(c => {
          const source = c.values.sources[setting.key];
          const changed = source === "lost_mode" || source === "haste";
          return <span role="cell" key={c.key} data-label={c.label} className={[c.key === inEffect && "in-effect", changed && "overridden"].filter(Boolean).join(" ") || undefined}>
            {duration(c.values.intervals[setting.key])}
            {source !== "household" && <small>{SOURCE_LABELS[source]}</small>}
          </span>;
        })}
        <span role="cell" data-label={`${installations[0]?.name ?? "Phone"} reports`}>{main ? <>{duration(main.effective[setting.key])}<small>{SOURCE_LABELS[main.sources[setting.key]] ?? main.sources[setting.key]}</small></> : "Not reported"}</span>
      </div>)}
      <div role="row" className="connection-row fixed">
        <span role="rowheader">Emergency stop check</span>
        <span role="cell" className="connection-span">Every 2 s while an alarm, message, lost mode or remote action is active. Not adjustable.</span>
      </div>
    </div>
    <p className="fine">{lostMode
      ? `Lost mode is requested for this phone${haste ? " with haste" : ""}. Its column applies once the phone collects it and has local recovery consent.`
      : "Lost mode and haste only shorten intervals, and only while active. Haste samples GPS every 10 seconds."} {main?.source === "phone" ? `${installations[0]?.name ?? "The phone"} uses a profile chosen on the phone, so none of these columns applies there.` : "The highlighted column is the one the main installation reports using."} A phone collects a new profile, lost mode or command at its next command check.</p>
    <ul className="connection-agreement" aria-label="Connection profile reported by each installation">
      {installations.filter(p => p.enrolled && !p.revoked).map(p => {
        const state = agreement(saved.settings, saved.revision, p.management?.connection_policy, rules);
        const text = state.state === "not_reported" ? `Not reported. ${notReported(p, now)} Until then it keeps its built-in intervals.`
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
