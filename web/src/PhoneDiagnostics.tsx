import { useEffect, useState } from "react";
import { Activity, Check, CircleAlert, Info } from "lucide-react";
import { api } from "./api";
import { attentionCount, diagnosticsReadiness, outOfDateText, type Check as DiagnosticCheck, type DiagnosticsInstallation, type OutOfDate, type Release } from "./diagnosticsReadiness";
import { elapsed } from "./freshness";
import { heldLabel, requestTiming, type QueuePhone } from "./profileQueue";

/** The last checks an installation completed, however long ago. */
type Report = {
  id: string; ran_at: number; received_at: number; device_id: string; profile_name: string; checks: DiagnosticCheck[];
  /** Why the results likely no longer describe the phone. Empty while they should. */
  out_of_date: OutOfDate[];
};
/** The newest request, while it has not produced a report. */
type Request = {
  id: string; status: string; created: number; expires: number; result: string | null; profile_name: string;
  /** Set while the request waits on the server: "active" or the profile it waits for. */
  hold_for?: string | null;
};
type Response = { report: Report | null; request: Request | null; device_id: string; server_checks: DiagnosticCheck[] };
/** A request just sent. deviceId is absent while it waits for whichever profile is in front. */
export type DiagnosticRequest = Pick<Request, "id" | "expires" | "created"> & { phoneId: string; deviceId?: string; profileName: string; holdFor?: string };
type Installation = DiagnosticsInstallation & { name: string };
/** A diagnostics request not answered yet. `installation` is the profile it is for, or "active". */
export type WaitingRequest = { id: string; device_id: string; status: string; expires: number; installation: string };

function waitingText(w: WaitingRequest, name: string) {
  if (w.status === "held") return `Queued. Runs when ${name} is in front. Expires ${new Date(w.expires * 1000).toLocaleString()}.`;
  if (w.status === "pending") return `Sent. ${name} collects it at its next check-in.`;
  return `${name} received it. Waiting for its report until ${new Date(w.expires * 1000).toLocaleTimeString()}.`;
}

function requestText(r: Request, nameOf: (id: string) => string) {
  if (r.status === "held") return `Queued. ${heldLabel(r.hold_for, nameOf)}. Request expires ${new Date(r.expires * 1000).toLocaleString()}.`;
  if (r.status === "pending" || r.status === "delivered") {
    return `${r.status === "delivered" ? "The phone received the request. Waiting for its report." : `Waiting for ${r.profile_name} to connect and run the checks.`} Request expires at ${new Date(r.expires * 1000).toLocaleTimeString()}.`;
  }
  if (r.status === "expired") return `The last request to ${r.profile_name} expired before a report came back. Retry when the phone is connected.`;
  return `The last request to ${r.profile_name} returned no report. ${r.result ?? ""}`.trim();
}

export function PhoneDiagnostics({ phone, installations, request, waiting, now, busy, release, onRun, onCancel }: {
  phone: QueuePhone;
  /** The main installation first, then linked profiles. Names are display names. */
  installations: Installation[];
  request?: DiagnosticRequest;
  /** Diagnostics requests still waiting for the phone. */
  waiting: WaitingRequest[];
  now: number;
  busy: boolean;
  release: Release;
  onRun: (installationId: string) => void;
  onCancel: (request: WaitingRequest) => void;
}) {
  const [data, setData] = useState<Response & { requestId?: string } | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string>();
  // A new request shows that installation's report.
  useEffect(() => { if (request) setSelected(request.deviceId); }, [request]);
  useEffect(() => {
    const controller = new AbortController();
    let active = false;
    const load = async () => {
      if (active) return;
      active = true;
      try {
        const scope = selected ? `?device=${encodeURIComponent(selected)}` : "";
        const result = await api<Response>(`/devices/${encodeURIComponent(phone.id)}/diagnostics${scope}`, { signal: controller.signal });
        if (!controller.signal.aborted) { setData({ ...result, requestId: request?.id }); setError(""); }
      } catch (e) {
        if (!controller.signal.aborted) setError((e as Error).message);
      } finally { active = false; }
    };
    void load();
    const timer = setInterval(load, 5000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [phone.id, selected, request]);

  // Another profile's results must not stand in while the chosen one loads.
  const loaded = data && (!selected || data.device_id === selected) ? data : null;
  const report = loaded?.report ?? null;
  // A request just sent is shown until the server's own record of it arrives.
  const latest: Request | null = request && data?.requestId !== request.id && (!selected || selected === request.deviceId)
    ? { ...request, profile_name: request.profileName, hold_for: request.holdFor, result: null,
      status: request.expires <= now ? "expired" : request.holdFor ? "held" : "pending" } : loaded?.request ?? null;
  const outOfDate = report?.out_of_date ?? [];
  const evaluated = installations.find(p => p.id === (loaded?.device_id ?? selected));
  const serverChecks = loaded?.server_checks ?? [];
  const attention = attentionCount(report?.checks, serverChecks);
  const multiple = installations.length > 1;
  const nameOf = (id: string) => installations.find(p => p.id === id)?.name ?? "this profile";
  return <section className="panel care-card diagnostics-report" id="phone-diagnostics" aria-labelledby="diagnostics-heading" tabIndex={-1}>
    <div className="panel-heading">
      <h2 id="diagnostics-heading"><Activity size={18} /> Phone diagnostics</h2>
      <div className="diagnostics-badges">
        {outOfDate.length > 0 && <span className="diagnostics-summary attention">Likely out of date</span>}
        {/* Old results cannot vouch for the phone now, so they never read "No issues flagged". */}
        {(attention > 0 || (outOfDate.length === 0 && (report || serverChecks.length > 0))) && <span className={`diagnostics-summary ${attention ? "attention" : "ok"}`}>{attention ? `${attention} ${attention === 1 ? "check needs" : "checks need"} attention` : "No issues flagged"}</span>}
      </div>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <ul className="diagnostics-installations" aria-label={multiple ? "Diagnostics by Android profile" : "Diagnostics readiness"}>
      {installations.map(p => {
        const readiness = diagnosticsReadiness(p, now, release);
        const waitingHere = waiting.find(w => w.installation === p.id);
        const timing = requestTiming(phone, p.id, nameOf, now);
        const viewing = (selected ?? data?.device_id) === p.id;
        return <li key={p.id} className={viewing ? "selected" : undefined}>
          <div>
            <strong>{p.name}{multiple && p.id === phone.id && p.name !== "Main" && <small className="profile-role">Main</small>}</strong>
            <small>{waitingHere ? waitingText(waitingHere, p.name) : readiness.ready && !timing.now ? `Not the active profile. Runs when ${p.name} is in front.` : readiness.detail}</small>
          </div>
          <div className="diagnostics-installation-actions">
            {multiple && <button type="button" className="secondary" aria-pressed={viewing} onClick={() => setSelected(p.id)}>
              {viewing ? "Showing report" : "Show report"}<span className="sr-only"> for {p.name}</span>
            </button>}
            {/* A waiting request can always be withdrawn, so the row is never stuck. */}
            {waitingHere ? <button type="button" className="secondary" disabled={busy} onClick={() => onCancel(waitingHere)}>
              {waitingHere.status === "delivered" ? "Stop retries" : "Cancel request"}<span className="sr-only"> for {p.name}</span>
            </button> : <button type="button" className="secondary" disabled={busy || !readiness.ready} onClick={() => onRun(p.id)}>
              {multiple ? timing.now ? "Run diagnostics" : "Run when active" : "Run diagnostics"}<span className="sr-only"> in {p.name}</span>
            </button>}
          </div>
        </li>;
      })}
    </ul>
    {multiple && <p className="fine">Each Android profile runs its own checks. The main installation reports phone-wide settings such as battery, network and storage. Android runs a profile’s checks only while that profile is in front, so a request for another profile waits until it is active. A waiting request expires after 24 hours and can be canceled here or under Recent commands.</p>}
    <div role="status" className="diagnostics-status">
      {latest && <p>{requestText(latest, nameOf)}{report && " The report below is from the previous run."}</p>}
      {report ? <p>{report.profile_name} ran these checks at <time dateTime={new Date(report.ran_at * 1000).toISOString()}>{new Date(report.ran_at * 1000).toLocaleString()}</time>.</p>
        : loaded ? !latest && <p>No diagnostics report{evaluated ? ` from ${evaluated.name}` : ""} yet. Run diagnostics while the phone is connected.</p>
        : !latest && !error && <p>Loading the last report…</p>}
    </div>
    {report && outOfDate.length > 0 && <div className="diagnostics-outdated">
      <strong><CircleAlert size={16} aria-hidden="true" /> This report is likely out of date</strong>
      <ul>{outOfDate.map(why => <li key={why.reason}>{outOfDateText(why, report.ran_at, now)}</li>)}</ul>
      <p>Run diagnostics for current results.</p>
    </div>}
    {(!!report || serverChecks.length > 0) && <ul className="diagnostics-checks">
      {serverChecks.map((check, index) => <CheckRow key={`server-${check.label}-${index}`} check={check} source={`Checked by the server now${evaluated && multiple ? ` for ${evaluated.name}` : ""}`} />)}
      {report?.checks.map((check, index) => <CheckRow key={`${check.label}-${index}`} check={check} source={outOfDate.length > 0 ? `Reported ${elapsed(now - report.ran_at)}` : undefined} />)}
    </ul>}
  </section>;
}

function CheckRow({ check, source }: { check: DiagnosticCheck; source?: string }) {
  return <li className={check.status}>
    {check.status === "ok" ? <Check size={17} aria-hidden="true" /> : check.status === "attention" ? <CircleAlert size={17} aria-hidden="true" /> : <Info size={17} aria-hidden="true" />}
    <div>
      <strong>{check.label}<span className="sr-only"> {check.status === "ok" ? "Passed" : check.status === "attention" ? "Needs attention" : "Information"}</span></strong>
      {source && <small className="check-source">{source}</small>}
      <p>{check.detail}</p>
    </div>
  </li>;
}
