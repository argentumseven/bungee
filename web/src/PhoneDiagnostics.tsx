import { useEffect, useState } from "react";
import { Activity, Check, CircleAlert, Info } from "lucide-react";
import { api } from "./api";
import { attentionCount, diagnosticsReadiness, type Check as DiagnosticCheck, type DiagnosticsInstallation, type Release } from "./diagnosticsReadiness";

type Report = {
  id: string; status: string; created: number; expires: number; device_id: string;
  received_at: number | null; result: string | null; checks: DiagnosticCheck[] | null; profile_name: string;
};
type Response = { report: Report | null; device_id: string; server_checks: DiagnosticCheck[] };
export type DiagnosticRequest = Pick<Report, "id" | "expires"> & { phoneId: string; deviceId: string; profileName: string; created: number };
type Installation = DiagnosticsInstallation & { name: string };

export function PhoneDiagnostics({ phone, installations, request, pending, now, busy, release, onRun }: {
  phone: { id: string; profiles_enabled?: boolean };
  /** The main installation first, then linked profiles. Names are display names. */
  installations: Installation[];
  request?: DiagnosticRequest;
  /** Installations with a diagnostics request still waiting for the phone. */
  pending: string[];
  now: number;
  busy: boolean;
  release: Release;
  onRun: (installationId: string) => void;
}) {
  const [data, setData] = useState<Response | null>(null);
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
        if (!controller.signal.aborted) { setData(result); setError(""); }
      } catch (e) {
        if (!controller.signal.aborted) setError((e as Error).message);
      } finally { active = false; }
    };
    void load();
    const timer = setInterval(load, 5000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [phone.id, selected, request]);

  const report = data?.report ?? null;
  const showRequest = request && (!selected || selected === request.deviceId) && report?.id !== request.id && (!report || report.created <= request.created);
  const displayed = showRequest
    ? { ...request, device_id: request.deviceId, profile_name: request.profileName, status: request.expires <= now ? "expired" : "pending", received_at: null, result: null, checks: null } : report;
  const evaluated = installations.find(p => p.id === (displayed?.device_id ?? data?.device_id));
  const serverChecks = data?.server_checks ?? [];
  const attention = attentionCount(displayed?.checks, serverChecks);
  const waiting = displayed && ["pending", "delivered"].includes(displayed.status);
  const multiple = installations.length > 1;
  return <section className="panel care-card diagnostics-report" id="phone-diagnostics" aria-labelledby="diagnostics-heading" tabIndex={-1}>
    <div className="panel-heading">
      <h2 id="diagnostics-heading"><Activity size={18} /> Phone diagnostics</h2>
      {(displayed?.checks || serverChecks.length > 0) && <span className={`diagnostics-summary ${attention ? "attention" : "ok"}`}>{attention ? `${attention} ${attention === 1 ? "check needs" : "checks need"} attention` : "No issues flagged"}</span>}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <ul className="diagnostics-installations" aria-label={multiple ? "Diagnostics by Android profile" : "Diagnostics readiness"}>
      {installations.map(p => {
        const readiness = diagnosticsReadiness(p, now, release);
        const waitingHere = pending.includes(p.id);
        const viewing = (selected ?? displayed?.device_id ?? data?.device_id) === p.id;
        return <li key={p.id} className={viewing ? "selected" : undefined}>
          <div>
            <strong>{p.name}{multiple && p.id === phone.id && <small className="profile-role">Main</small>}</strong>
            <small>{waitingHere ? "Request waiting for this installation." : readiness.detail}</small>
          </div>
          <div className="diagnostics-installation-actions">
            {multiple && <button type="button" className="secondary" aria-pressed={viewing} onClick={() => setSelected(p.id)}>
              {viewing ? "Showing report" : "Show report"}<span className="sr-only"> for {p.name}</span>
            </button>}
            <button type="button" className="secondary" disabled={busy || !readiness.ready || waitingHere} onClick={() => onRun(p.id)}>
              Run diagnostics<span className="sr-only"> in {p.name}</span>
            </button>
          </div>
        </li>;
      })}
    </ul>
    {multiple && <p className="fine">Each Android profile runs its own checks. The main installation reports phone-wide settings such as battery, network and storage. A chosen profile runs its checks whether or not it is the active profile.</p>}
    <div role="status" className="diagnostics-status">
      {!displayed ? <p>No diagnostics report{evaluated ? ` from ${evaluated.name}` : ""} in the last 24 hours. Run diagnostics while the phone is connected.</p>
        : waiting ? <p>{displayed.status === "delivered" ? "The phone received the request. Waiting for its report." : `Waiting for ${displayed.profile_name} to connect and run the checks.`} Request expires at {new Date(displayed.expires * 1000).toLocaleTimeString()}.</p>
        : displayed.checks && displayed.received_at ? <p>{displayed.profile_name} reported in at <time dateTime={new Date(displayed.received_at * 1000).toISOString()}>{new Date(displayed.received_at * 1000).toLocaleString()}</time>.</p>
        : <p>{displayed.status === "expired" ? "The request expired before a report came back. Retry when the phone is connected." : displayed.result || "The phone did not return a report."}</p>}
    </div>
    {(!!displayed?.checks?.length || serverChecks.length > 0) && <ul className="diagnostics-checks">
      {serverChecks.map((check, index) => <CheckRow key={`server-${check.label}-${index}`} check={check} source={`Checked by the server now${evaluated && multiple ? ` for ${evaluated.name}` : ""}`} />)}
      {displayed?.checks?.map((check, index) => <CheckRow key={`${check.label}-${index}`} check={check} />)}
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
