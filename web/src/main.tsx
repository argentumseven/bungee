import React, { useEffect, useMemo, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  ArrowDownLeft,
  ArrowRight,
  BellRing,
  Camera,
  Check,
  ChevronRight,
  CircleHelp,
  Clipboard,
  Clock3,
  Compass,
  Fingerprint,
  Heart,
  House,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  MapPin,
  History,
  Download,
  MessageSquare,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  Settings,
  ShieldCheck,
  Smartphone,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
import { PairingKeyField } from "./PairingKeyField";
import { InvitationQr } from "./InvitationQr";
import { invitationText, readPairingKey } from "./pairingKey";
import { version as releaseVersion, android_version_code as releaseCode } from "../../release.json";
import "./style.css";
import { api, ApiError } from "./api";
import { gpsTrail, currentEstimate, savedPosition, uncertainPosition } from "./gpsTrail";
import {
  PrivateMap,
  NetworkCard,
  geoLabel,
  type NetworkObservation,
} from "./PrivateMap";
import { DeviceRecords } from "./DeviceRecords";
import { DeviceCare } from "./DeviceCare";
import { PhoneHeader, ProfileDot, ConnectionBadge, HealthLabel, focusLabel, phoneConnection, profileName, type PhoneProfiles, type ProfileAgent } from "./PhoneStatus";
import { current } from "./freshness";
import { heldLabel, heldToast, requestTiming } from "./profileQueue";
import { ProfileSetup } from "./ProfileSetup";
import { PairingError } from "./PairingError";
import { AppearanceControl, useAppearance } from "./Appearance";
import { RecoveryMessagePreview } from "./RecoveryMessagePreview";
import { PasswordSettings } from "./PasswordSettings";
import { RecoveryCaptures } from "./RecoveryPhotos";
import { PhoneDiagnostics, type DiagnosticRequest, type WaitingRequest } from "./PhoneDiagnostics";
import { diagnosticsReadiness } from "./diagnosticsReadiness";
import { installationCamera, recoveryCamera, reportedBackground } from "./recoveryCamera";
import { SharingHistory } from "./SharingHistory";
import { ActivityLog } from "./ActivityLog";
import { SharingRecovery } from "./SharingRecovery";
import { MapManager } from "./MapManager";
import { AppUpdates } from "./AppUpdates";
import { ServerUpdates } from "./ServerUpdates";
import { HistoryImport } from "./HistoryImport";
import { loadPages, mergeNewest, PAGE_SIZE, withDeadline, type HistoryPage } from "./historyPages";

type Location = {
  latitude: number;
  longitude: number;
  accuracy: number;
  source?: string;
  samples?: number;
  system_vpn?: boolean | null;
  observed_at: number;
};
type Device = PhoneProfiles & {
  id: string;
  name: string;
  address: string;
  created: number;
  last_seen: number | null;
  last_contact?: number | null;
  revoked: boolean;
  enrolled: boolean;
  enrollment_state?: "pending" | "expired" | "enrolled" | "revoked";
  wg_public_key?: string;
  can_purge_binding?: boolean;
  preshared_key: boolean;
  capabilities: string[];
  network?: NetworkObservation | null;
  management_report_at?: number | null;
  management?: { connection_health?: Health | null; foreground_user?: boolean | null; camera?: { armed: boolean } | null;
    recovery_consent?: boolean; delivery?: { gps_access?: string | null; restart_allowed?: boolean } | null };
  last_location?:Location|null;
  binding_released?:boolean;
  telemetry: null | {
    battery: number;
    charging: boolean;
    location: Location | null;
    device_owner: boolean;
  };
};
type Health = { since:number; reported_at:number; connection:string; system_vpn:boolean|null; signal_dbm:number|null; attempts:number; succeeded:number; last_rtt_ms:number|null; mean_rtt_ms:number; jitter_ms:number };
type Command = {
  id: string;
  device_id: string;
  kind: string;
  created: number;
  expires: number;
  status: string;
  result: string | null;
  delivery_uncertain?: boolean;
  receipt_received_at?: number | null;
  /** For a request waiting on the server: "active" or the profile it waits for. */
  hold_for?: string | null;
};
const ago = (t: number | null) =>
  t
    ? Date.now() / 1000 - t < 90
      ? "Just now"
      : Date.now() / 1000 - t < 3600
        ? `${Math.floor((Date.now() / 1000 - t) / 60)} min ago`
        : new Date(t * 1000).toLocaleString()
    : "Not connected yet";
const online = (d: Device) => !d.revoked && current(d, Date.now() / 1000, d.last_contact ?? d.last_seen);
function Brand() {
  return (
    <div className="brand">
      <img className="brand-mark" src="/bungee-mark.png" width="48" height="48" alt="" aria-hidden="true" />
      bungee<span className="brand-dot">.</span>
    </div>
  );
}
const CAPTURES = "Recovery captures";
const PROFILE_COMMANDS = ["take_picture", "message", "clear_message", "diagnostics"];

function App() {
  const [loginNotice, setLoginNotice] = useState("");
  const appearance = useAppearance();
  const [auth, setAuth] = useState<boolean | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]),
    [commands, setCommands] = useState<Command[]>([]),
    [selected, setSelected] = useState(""),
    [page, setPage] = useState("Overview");
  const [devicesExpanded, setDevicesExpanded] = useState(true);
  const [photoScope, setPhotoScope] = useState("");
  const [diagnosticsRequest, setDiagnosticsRequest] = useState<DiagnosticRequest>();
  const [profileChoice, setProfileChoice] = useState<{ phoneId: string; profileId: string }>();
  const [profileSetup, setProfileSetup] = useState<{ phoneId: string; invite: boolean; request: number }>();
  const [pairingError, setPairingError] = useState("");
  const invitationRequest = useRef(0);
  const [recordsDevice,setRecordsDevice]=useState("");
  const [pairingTarget,setPairingTarget]=useState<Device|null>(null);
  const [trackingTab,setTrackingTab]=useState("Current estimate");
  const [modal, setModal] = useState<
      "enroll" | "message" | "disconnect" | "revoke" | "clear_location" | "purge_binding" | "erase_archive" | "reconnect" | "help" | null
    >(null),
    [toast, setToast] = useState("");
  const [name, setName] = useState(""),
    [wgKey, setWgKey] = useState(""),
    [previousWgKey, setPreviousWgKey] = useState(""),
    [bundle, setBundle] = useState(""),
    [message, setMessage] = useState(""),
    [lastRefresh, setLastRefresh] = useState<number | null>(null);
  // Phone report times are server times; compare them with the server's clock, not this browser's.
  const [clockSkew, setClockSkew] = useState(0);
  const [clearTarget, setClearTarget] = useState<Device | null>(null);
  const [bindingTarget, setBindingTarget] = useState<Device | null>(null);
  const [purgedBinding,setPurgedBinding]=useState<Device|null>(null);
  const [registrationTarget,setRegistrationTarget]=useState<Device|null>(null);
  const active = devices.filter((d) => !d.revoked),
    device = (page==="Tracking"?devices:active).find((d) => d.id === selected) || active[0] || (page==="Tracking"?devices[0]:undefined);
  const load = async () => {
    try {
      const data = await api<{ devices: Device[]; commands: Command[]; server_time?: number }>(
        "/devices",
      );
      if (typeof data.server_time === "number") setClockSkew(data.server_time - Date.now() / 1000);
      setDevices(data.devices);
      setCommands(data.commands);
      setLastRefresh(Date.now());
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const serverNow = () => Date.now() / 1000 + clockSkew;
  const profiles = device ? [device, ...(device.profiles ?? [])] : [];
  const selectedProfileId = profileChoice?.phoneId === device?.id ? profileChoice?.profileId : undefined;
  const manualProfile = profiles.find(p => p.id === selectedProfileId);
  const activeId = device?.focus?.state === "active" ? device.focus.id : undefined;
  const activeProfile = profiles.find(p => p.id === activeId);
  const target = device?.profiles_enabled ? (selectedProfileId ? manualProfile : activeProfile) : device;
  const targetName = target && device ? profileName(device, target.id) : undefined;
  const mainInBackground = !!device?.profiles_enabled && (activeProfile ? activeProfile.id !== device.id : reportedBackground(device, serverNow()));
  const automaticLegacy = !!device?.profiles_enabled && !selectedProfileId && device.focus?.state === "active" && device.focus.since_ms == null;
  const nameOf = (id: string) => (device && profileName(device, id)) || "this profile";
  // Requests for a profile that is not in front wait on the server; this says so before they are sent.
  const timing = device ? requestTiming({ ...device, connected: phoneConnection(device, serverNow()).tone === "good" }, selectedProfileId ?? "active", nameOf, serverNow()) : undefined;
  const waits = !!device?.profiles_enabled && !!timing && !timing.now && (!selectedProfileId || !!manualProfile);
  const locationWaits = !!device?.profiles_enabled && device.focus?.state !== "active";
  const focusHelp = selectedProfileId && !manualProfile
    ? "The selected profile is no longer paired. Choose another profile or Automatic."
    : automaticLegacy
      ? "The active profile runs an app from before foreground reports. Choose it manually, or update Bungee there."
      : timing?.detail ?? "";
  const camera = target && device?.profiles_enabled ? installationCamera(target, serverNow()) : null;
  const picture = !device?.profiles_enabled ? recoveryCamera(device, serverNow())
    : camera?.ready && target ? { target: { ...target, name: targetName ?? target.name }, detail: `Front camera in ${targetName} · locally approved` }
    : { target: undefined, detail: camera?.detail ?? focusHelp };
  const release = { version: releaseVersion, code: releaseCode };
  const diagnosticsHelp = automaticLegacy ? "Choose this profile manually until it reports foreground support."
    : !target ? focusHelp
    : diagnosticsReadiness(target, serverNow(), release).detail;
  // Android gives GPS only to the foreground user: while a linked profile that collects GPS is active, the server
  // sends phone-level location requests there instead of to the backgrounded main installation.
  const locationProfile = mainInBackground && activeProfile && activeProfile.id !== device?.id ? activeProfile : undefined;
  // The server accepts a waiting request when some profile it could run in has the capability.
  const canQueue = (p: Device | ProfileAgent, kind: string) => !!p.enrolled && !p.revoked && p.capabilities.includes(kind)
    && (kind !== "take_picture" || p.management?.camera?.enabled !== false);
  const locationReady = (kind: string) => !!device?.enrolled && (locationWaits ? profiles.some(p => canQueue(p, kind))
    : !!locationProfile?.capabilities.includes(kind) || device.capabilities.includes(kind));
  const profileCommandReady = (kind: string) => waits
    ? (manualProfile ? canQueue(manualProfile, kind) : profiles.some(p => canQueue(p, kind)))
    : kind === "take_picture" ? !!picture.target
    : !!target?.enrolled && !automaticLegacy && target.capabilities.includes(kind);
  const queuedNote = (kind: string) => profileCommandReady(kind) ? `${timing!.button} · waits up to 24 h`
    : kind === "take_picture" ? `Enable theft photos and approve recovery commands in ${manualProfile ? nameOf(manualProfile.id) : "a profile"} on the phone.`
    : `Approve recovery commands in ${manualProfile ? nameOf(manualProfile.id) : "a profile"} on the phone.`;
  // Waiting diagnostics count against the profile they wait for, or "active" while no profile is in front.
  const diagnosticsWaiting: WaitingRequest[] = commands.filter(c => c.kind === "diagnostics" && ["pending", "delivered", "held"].includes(c.status))
    .map(c => ({ id: c.id, device_id: c.device_id, status: c.status, expires: c.expires, installation: c.status === "held" ? c.hold_for ?? "active" : c.device_id }));
  const diagnosticsPending = diagnosticsWaiting.map(w => w.installation);
  const pendingDiagnostics = diagnosticsPending.includes(selectedProfileId ?? activeId ?? (device?.profiles_enabled ? "active" : device?.id ?? ""));

  const openPhone = (id: string) => {
    setSelected(id);
    setDevicesExpanded(true);
    setPage("Devices");
  };
  const openCaptures = () => {
    setPhotoScope("");
    setPage(CAPTURES);
  };
  const manageProfiles = (phoneId: string, invite: boolean) => {
    setRecordsDevice(phoneId);
    // Opening setup again from the same phone card should start a fresh form.
    setProfileSetup(previous => ({ phoneId, invite, request: (previous?.request ?? 0) + 1 }));
    setPage("Pairing & history");
  };
  const managedPhone = active.find(phone => phone.id === profileSetup?.phoneId && phone.id === recordsDevice);
  const recentCommands = commands.filter(c => profiles.some(p => p.id === c.device_id));
  useEffect(() => {
    if (page === "Pairing & history" && profileSetup) {
      requestAnimationFrame(() => document.getElementById("profile-management")?.scrollIntoView({ block: "start" }));
    }
  }, [page, profileSetup]);
  useEffect(() => {
    api("/session")
      .then(() => setAuth(true))
      .catch(() => setAuth(false));
  }, []);
  useEffect(()=>{window.scrollTo({top:0,left:0,behavior:"instant"});},[page,selected]);
  useEffect(()=>{
    const show=()=>{setPage("Settings");window.setTimeout(()=>document.getElementById("map-downloads")?.scrollIntoView({behavior:"smooth",block:"start"}),0);};
    window.addEventListener("bungee:maps",show);
    return()=>window.removeEventListener("bungee:maps",show);
  },[]);
  useEffect(() => {
    const expire = () => {
      invitationRequest.current++;
      setWgKey("");
      setAuth(false);
      setDevices([]);
      setCommands([]);
      setPhotoScope("");
      setProfileChoice(undefined);
      setProfileSetup(undefined);
      setPairingError("");
      setDiagnosticsRequest(undefined);
      setSelected("");
      setPage("Overview");
      setTrackingTab("Current estimate");
      setModal(null);
      setClearTarget(null);
      setBindingTarget(null);
      setPurgedBinding(null);setRegistrationTarget(null);setPairingTarget(null);setRecordsDevice("");
      setBundle("");
      setPreviousWgKey("");
    };
    window.addEventListener("bungee:session-expired", expire);
    return () => window.removeEventListener("bungee:session-expired", expire);
  }, []);
  useEffect(() => {
    if (!auth) return;
    void load();
    const id = setInterval(load, 5000);
    const refresh=()=>void load();window.addEventListener("bungee:refresh",refresh);
    return () => {clearInterval(id);window.removeEventListener("bungee:refresh",refresh);};
  }, [auth]);
  useEffect(() => {
    if (!diagnosticsRequest || diagnosticsRequest.phoneId !== device?.id) return;
    const report = document.getElementById("phone-diagnostics");
    report?.focus({ preventScroll: true });
    report?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [diagnosticsRequest, device?.id]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 6000);
    return () => clearTimeout(id);
  }, [toast]);
  async function login(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    // Autofill/password managers can update the native field without notifying
    // React. Read the form before changing state; preserve the password exactly.
    const password = new FormData(form).get("password");
    if (typeof password !== "string" || !password) {
      setError("Enter the administrator password.");
      return;
    }
    setBusy(true);
    setError("");
    let accepted = false;
    try {
      await api("/session", {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      accepted = true;
      form.reset();
      // Confirm the browser sends its new HttpOnly cookie before showing any
      // household data. A blocked cookie must not look like a wrong password.
      await api("/session");
      setAuth(true);
    } catch (e) {
      setError(accepted && e instanceof ApiError && e.status === 401
        ? "Your password was accepted, but this browser could not confirm its session. Allow cookies for this server and try again."
        : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** [installation] names one installation of the phone explicitly, independent of the profile target. */
  async function send(kind: string, text?: string, installation?: string) {
    if (!device) return;
    const scoped = PROFILE_COMMANDS.includes(kind);
    const chosen = installation ? profiles.find(p => p.id === installation) : undefined;
    if (installation && (!chosen || !diagnosticsReadiness(chosen, serverNow(), release).ready)) {
      setError(chosen ? diagnosticsReadiness(chosen, serverNow(), release).detail : "This profile is no longer paired.");
      return;
    }
    if (!installation && scoped && !profileCommandReady(kind)) {
      setError(kind === "diagnostics" ? diagnosticsHelp : kind === "take_picture" ? picture.detail : "Choose a profile that has approved recovery messages.");
      return;
    }
    setBusy(true);
    try {
      const queued = await api<{ id: string; device_id: string; status: string; hold_for?: string; created: number; expires: number }>(`/devices/${device.id}/commands`, {
        method: "POST",
        body: JSON.stringify({
          kind,
          message: text,
          profile: installation ?? (scoped && device.profiles_enabled ? manualProfile?.id ?? "active" : undefined),
        }),
      });
      const held = queued.status === "held";
      const waitingFor = held && queued.hold_for !== "active" ? queued.hold_for : undefined;
      const destination = held ? (waitingFor ? nameOf(waitingFor) : "the active profile") : profileName(device, queued.device_id) ?? device.name;
      // A request for "active" has no installation until the phone reports which profile is in front.
      if (kind === "diagnostics") setDiagnosticsRequest({ id: queued.id, created: queued.created, expires: queued.expires, phoneId: device.id,
        deviceId: held ? waitingFor : queued.device_id, profileName: destination, holdFor: held ? queued.hold_for : undefined });
      else if (held) setToast(heldToast(queued.hold_for, nameOf));
      else if (kind === "recover_sharing") setToast(`Sharing recovery queued until ${new Date(queued.expires * 1000).toLocaleTimeString()}. Check Recent commands for the phone’s response.`);
      else if (kind === "take_picture") setToast(`Picture requested in ${destination}. Check Recent commands for its response.`);
      else setToast((scoped || queued.device_id !== device.id) && device.profiles_enabled ? `Command queued for ${destination}.` : "Command queued. Check Recent commands for the phone’s response.");
      setModal(null);
      setMessage("");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function cancelCommand(c: { id: string; device_id: string; status: string }) {
    setBusy(true);
    try {
      await api(`/devices/${c.device_id}/commands/${c.id}`, { method: "DELETE" });
      setToast(c.status === "delivered" ? "Retries stopped. A command already offered may still complete." : c.status === "held" ? "Request canceled. It had not reached the phone." : "Command canceled before delivery.");
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function enroll(e: React.FormEvent, target?: Device) {
    e.preventDefault();
    if (busy) return;
    const parsed = readPairingKey(wgKey);
    if ("error" in parsed) {
      setPairingError(parsed.error);
      return;
    }
    const request = ++invitationRequest.current;
    setPairingError("");
    setBusy(true);
    try {
      const data = await api(target ? `/devices/${target.id}/reconnect` : "/enrollments", {
        method: "POST",
        body: JSON.stringify({
          wg_public_key: parsed.key,
          ...(!target && { name }),
        }),
      });
      if (request !== invitationRequest.current) return;
      setBundle(invitationText(data, parsed.key));
      if (target) {
        setName(target.name);
        setModal("enroll");
        setToast("New invitation ready. The same device’s GPS and saved history were kept.");
      }
      await load();
    } catch (e) {
      if (request === invitationRequest.current) setPairingError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function revoke() {
    if (!pairingTarget) return;
    setBusy(true);
    try {
      await api(`/devices/${pairingTarget.id}`, { method: "DELETE" });
      setModal(null);
      setToast(
        "Device revoked. Saved locations, photos and check-ins were erased; server access was removed.",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function clearLocation() {
    if (!clearTarget) return;
    setBusy(true);
    try {
      await api(`/devices/${clearTarget.id}/history`, { method: "DELETE" });
      setModal(null);
      setClearTarget(null);
      setToast(
        "Saved history erased. New fixes can appear while sharing remains enabled.",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function close() {
    invitationRequest.current++;
    setWgKey("");
    setModal(null);
    setPairingError("");
    setClearTarget(null);
    setBundle("");
    setPreviousWgKey("");
    setError("");
  }
  if (auth === null)
    return (
      <div className="loading">
        <Brand />
        <LoaderCircle className="spin" />
      </div>
    );
  if (!auth)
    return (
      <main className="login-layout">
        <section className="login-story">
          <Brand />
          <div>
            <span className="eyebrow">SELF-HOSTED DEVICE FINDER</span>
            <h1>
              Find your
              <br />
              household’s
              <br />
              <em>phones.</em>
            </h1>
            <p>
              Check locations, send recovery messages and manage paired phones
              from your own server.
            </p>
          </div>
          <div className="story-footer">
            <ShieldCheck size={18} /> Phone records are stored on your server.
          </div>
        </section>
        <section className="login-panel">
          <div className="login-appearance"><AppearanceControl {...appearance} /></div>
          <div className="login-form">
            <div className="icon-tile">
              <Fingerprint size={30} />
            </div>
            <span className="eyebrow">BUNGEE ADMINISTRATION</span>
            <h2>Sign in to Bungee</h2>
            <p>
              Enter the administrator password for this server.
            </p>
            <form onSubmit={login}>
              {loginNotice && <p role="status">{loginNotice}</p>}
              <label htmlFor="password">Server administrator password</label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                minLength={16}
                autoCapitalize="none"
                spellCheck={false}
              />
              {error && (
                <div className="error" role="alert">
                  {error}
                </div>
              )}
              <button className="primary full" disabled={busy}>
                {busy ? (
                  <LoaderCircle className="spin" size={18} />
                ) : (
                  <LockKeyhole size={17} />
                )}
                Sign in
                <ArrowRight size={17} />
              </button>
            </form>
            <p className="fine">
              <LockKeyhole size={13} /> Use the password chosen during installation. Forgotten it? Reset it on the server with the host password command.
            </p>
          </div>
          <div className="login-caption">
            ANDROID & GRAPHENEOS
          </div>
        </section>
      </main>
    );
  return (
    <div className="shell">
      <aside className="sidebar">
        <Brand />
        <div className="household">
          <div className="house-icon">
            <House size={19} />
          </div>
          <div>
            <strong>My household</strong>
            <small>Paired phones</small>
          </div>
          <ShieldCheck size={16} />
        </div>
        <span className="nav-label">WORKSPACE</span>
        <nav>
          {[
            { name: "Overview", icon: House },
            { name: "Devices", icon: Smartphone },
            { name: "Device care", icon: ShieldCheck },
            { name: "Pairing & history", icon: KeyRound },
            { name: "Tracking", icon: Compass },
            { name: CAPTURES, icon: Camera },
            { name: "Tunnels", icon: Radio },
            { name: "Activity", icon: Activity },
            { name: "Settings", icon: Settings },
          ].map(({ name, icon: Icon }) => (
            <React.Fragment key={name}>
              <button
                className={page === name ? "nav-item active" : "nav-item"}
                aria-current={page === name ? "page" : undefined}
                aria-expanded={name === "Devices" ? devicesExpanded : undefined}
                aria-controls={name === "Devices" && devicesExpanded ? "sidebar-phones" : undefined}
                onClick={() => {
                  if (name === "Devices" && page === "Devices") { setDevicesExpanded(value => !value); return; }
                  if (name === "Devices") setDevicesExpanded(true);
                  if (name === "Pairing & history") { setRecordsDevice(""); setProfileSetup(undefined); }
                  if (name === CAPTURES) { openCaptures(); return; }
                  setPage(name);
                }}
              >
                <Icon size={19} />
                {name}
                {name === "Devices" && <span className="nav-count">{active.length}</span>}
              </button>
              {name === "Devices" && devicesExpanded && <div className="nav-phones" id="sidebar-phones" aria-label="Paired phones" data-current={page === "Devices"}>
                {active.map(phone => {
                  const current = page === "Devices" && device?.id === phone.id;
                  return <div className="nav-phone-row" key={phone.id}>
                    <button type="button" className={current ? "nav-item active" : "nav-item"} aria-current={current ? "page" : undefined} onClick={() => openPhone(phone.id)}>
                      <ProfileDot phone={phone} now={serverNow()} /><span>{phone.name}</span>
                    </button>
                  </div>;
                })}
              </div>}
            </React.Fragment>
          ))}

        </nav>
        <div className="sidebar-bottom">
          <div className="privacy-note">
            <div>
              <ShieldCheck size={18} />
              <strong>Local storage</strong>
            </div>
            <p>Location history is kept until you erase it.</p>
            <span>
              <i className="status-dot" /> Self-hosted
            </span>
          </div>
          <button className="nav-item" onClick={() => setModal("help")}>
            <CircleHelp size={18} />
            Getting started
            <ArrowDownLeft size={15} />
          </button>
          <button
            className="nav-item"
            onClick={async () => {
              await api("/session", { method: "DELETE" });
              setAuth(false);
            }}
          >
            <LogOut size={18} />
            Lock dashboard
          </button>
          <div className="sidebar-foot">
            BUNGEE <span>SELF-HOSTED · v{releaseVersion}</span>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            My household
            <ChevronRight size={14} />
            <strong>{page}</strong>
          </div>
          <div className="top-status">
            <AppearanceControl {...appearance} />
            <i className="status-dot" />
            Self-hosted
          </div>
        </header>
        <main className="main">
          <div className="page-heading">
            <div>
              <div className="eyebrow">HOUSEHOLD PHONES</div>
              <h1>
                {page === "Devices" && device ? device.name : page}
              </h1>
              <p>
                {page === "Overview"
                  ? "All household phones, their battery and last reported connection."
                  : page === "Devices"
                    ? "Recovery controls and tasks for this phone."
                    : page === "Device care"
                      ? "Lost mode, theft photos and the phone’s last reported settings."
                      : page === "Pairing & history"
                        ? "Manage phone connections, saved history and erasure in one place."
                      : page === "Tracking"
                        ? "Current estimates, movement history and network locations."
                        : page === CAPTURES
                          ? "Pictures from failed credential attempts, recovery requests and labelled camera tests."
                        : page === "Activity"
                          ? "Enrollment, administrator access and command events."
                          : "Connection, permissions and data retention."}
              </p>
            </div>
            {["Overview", "Devices"].includes(page) && (
              <button
                className="primary"
                onClick={() => {
                  setName("");
                  setWgKey("");
                  setBundle("");
                  setPreviousWgKey("");
                  setModal("enroll");
                }}
              >
                <Plus size={18} />
                Add a device
              </button>
            )}
          </div>
          {error && (
            <div className="error banner" role="alert">
              {error} <button onClick={load}>Retry</button>
            </div>
          )}
          {page === "Overview" && <section className="phone-overview" aria-label="Your devices">
            {active.length===0 && <section className="panel care-card"><h2>No paired phones</h2><p>Add a device and scan its invitation in Bungee.</p></section>}
            {active.map(d => <button type="button" className="panel phone-card" key={d.id} onClick={() => openPhone(d.id)}>
                <div className="phone-card-heading"><Smartphone size={24} /><h2>{d.name}</h2><ConnectionBadge phone={d} now={serverNow()} /></div>
                <dl>
                  <div><dt>Battery</dt><dd>{d.telemetry ? `${d.telemetry.battery}%${d.telemetry.charging ? " · charging" : ""}` : "Not reported"}</dd></div>
                  <div><dt>{d.profiles_enabled ? "Main sharing health" : "Sharing health"}</dt><dd><HealthLabel phone={d} now={serverNow()} /></dd></div>
                  <div><dt>Network</dt><dd>{connectionLabel(d)}{d.management?.connection_health?.signal_dbm != null && ` · ${d.management.connection_health.signal_dbm} dBm`}</dd></div>
                  <div><dt>{d.profiles_enabled ? "Active Android profile" : "Last contact"}</dt><dd>{d.profiles_enabled ? focusLabel(d, serverNow()) : ago(d.last_contact ?? d.last_seen)}</dd></div>
                </dl>
                <span className="phone-card-link">Open recovery controls <ArrowRight size={15} /></span>
              </button>)}
          </section>}
          {page === "Devices" && (
            <>
              {device && <>
                <PhoneHeader phone={device} networkLabel={connectionLabel(device)} now={serverNow()}>
                  <div className="phone-links">
                    <button type="button" className="secondary" onClick={() => setPage("Device care")}>Care settings</button>
                    <button type="button" className="secondary" onClick={() => { setTrackingTab("Current estimate"); setPage("Tracking"); }}>Tracking &amp; history</button>
                    <button type="button" className="secondary" onClick={() => { setProfileSetup(undefined); setRecordsDevice(device.id); setPage("Pairing & history"); }}>Pairing &amp; history settings</button>
                    <button type="button" className="secondary" disabled={!device.enrolled} onClick={() => manageProfiles(device.id, true)}><Plus size={16} /> Add Android profile</button>
                  </div>
                </PhoneHeader>
              </>}
              {device ? <>
              <div className="dashboard-grid device-detail-grid">
                <section className="panel location-panel">
                  <div className="panel-heading">
                    <h2>
                      <MapPin size={17} />
                      Last-known location
                    </h2>
                    <span className="map-badge">
                      <LockKeyhole size={11} />
                      LOCAL VIEW
                    </span>
                  </div>
                  <LocationView device={device} />
                  <div className="location-footer">
                    <div>
                      <span className="icon-tile small">
                        <Compass size={18} />
                      </span>
                      <div>
                        <strong>
                          {device?.telemetry?.location
                            ? device.name
                            : "No saved location"}
                        </strong>
                        <small>
                          {device?.telemetry?.location
                            ? `Accuracy ±${Math.round(device.telemetry.location.accuracy)} m · observed ${ago(device.telemetry.location.observed_at)}`
                            : "Start GPS sharing on the phone to save its location."}
                        </small>
                      </div>
                    </div>
                    <span className="subtle">NO EXTERNAL MAP REQUESTS</span>
                  </div>
                </section>
              </div>
              <div className="lower-grid">
                <section className="panel recovery-controls">
                  <div className="panel-heading">
                    <h2>Recovery commands</h2>
                    <span className="subtle">
                      {device ? device.name : "SELECT A PAIRED DEVICE"}
                    </span>
                  </div>
                  <div className="recovery-controls-body">
                    <button className="stop-actions" disabled={busy || !device?.enrolled || !device.capabilities.includes("stop_all")} onClick={() => send("stop_all")}><VolumeX size={18}/> Stop all Bungee actions <small>Stop sound, flash and remote GPS; clear messages and lost mode</small></button>
                    <p className="fine">A stop waits for the phone to connect. It cancels outstanding commands. It cannot unlock Android after a screen lock has already happened.</p>
                    <SharingRecovery phone={device} busy={busy} now={serverNow()} onRecover={() => send("recover_sharing")}
                      onHistory={() => { setTrackingTab("Sharing history"); setPage("Tracking"); }}
                      pending={commands.some(c => c.device_id === device?.id && c.kind === "recover_sharing" && ["pending", "delivered"].includes(c.status))} />
                    <p className="fine">Refresh location makes a temporary GPS request even when automatic GPS sharing is off. Approved recovery commands and location permission are required. A locally stopped or offline app must reconnect before it can receive the request.</p>
                    {device.profiles_enabled && <div className="command-target">
                      <label htmlFor="command-profile">Target for profile commands</label>
                      <select id="command-profile" value={selectedProfileId ?? "active"} onChange={e => setProfileChoice(e.target.value === "active" ? undefined : { phoneId: device.id, profileId: e.target.value })}>
                        <option value="active">Automatic · active profile</option>
                        {selectedProfileId && !manualProfile && <option value={selectedProfileId} disabled>Selected profile disconnected</option>}
                        {profiles.filter(p => p.enrolled).map(p => <option key={p.id} value={p.id}>{profileName(device, p.id)}{p.id === device.id && device.main_profile_name !== "Main" ? " · Main" : ""}</option>)}
                      </select>
                      <p className={waits ? "command-waits" : undefined}>{selectedProfileId && !manualProfile ? focusHelp : automaticLegacy ? focusHelp : timing?.detail} Location requests use the active profile when it shares GPS; other shared controls use the main installation.</p>
                    </div>}
                    <div className="actions-grid">
                      {[
                        {
                          kind: "locate",
                          name: "Refresh location",
                          desc: "Temporary GPS · works with automatic sharing off",
                          icon: MapPin,
                        },
                        {
                          kind: "ring",
                          name: "Sound alarm",
                          desc: "Up to 30 sec · maximum alarm volume",
                          icon: BellRing,
                        },
                        {
                          kind: "diagnostics",
                          name: "Check phone diagnostics",
                          desc: waits ? queuedNote("diagnostics") : diagnosticsHelp,
                          icon: Activity,
                        },
                        {kind:"best_guess",name:"Best guess",desc:"Collect a longer GPS burst",icon:Compass},
                        {kind:"ring_flash",name:"Alarm + flash",desc:"Sound and rear-camera flash",icon:BellRing},
                        {kind:"flash",name:"Flash only",desc:"Find the phone visually",icon:Zap},
                        {kind:"take_picture",name:waits ? manualProfile ? `Take picture in ${nameOf(manualProfile.id)}` : "Take picture" : picture.target ? `Take picture in ${picture.target.name}` : "Take picture",desc:waits ? queuedNote("take_picture") : picture.detail,icon:Camera},
                        {
                          kind: "message",
                          name: "Leave a message",
                          desc: waits ? queuedNote("message") : profileCommandReady("message") ? "An Android notification" : target ? "Recovery messages need local approval and notification access." : focusHelp,
                          icon: MessageSquare,
                        },
                        {
                          kind: "lock",
                          name: "Lock device",
                          desc: "Standard Android lock · unlock normally",
                          icon: LockKeyhole,
                        },
                      ].map(({ kind, name, desc: baseDesc, icon: Icon }) => {
                        const viaProfile = ["locate", "best_guess"].includes(kind) && locationProfile?.capabilities.includes(kind);
                        const desc = locationWaits && ["locate", "best_guess"].includes(kind)
                          ? `${baseDesc} · ${device.focus?.state === "switching" ? "runs when the profile switch finishes" : `${timing!.button.toLowerCase()}, in that profile`}`
                          : viaProfile
                          ? `${baseDesc} · uses ${profileName(device, locationProfile!.id)}, the active profile`
                          : mainInBackground && ["locate", "best_guess", "ring", "ring_flash", "flash", "lock"].includes(kind)
                          ? `${baseDesc} · ${device.main_profile_name || "Main profile"} is in the background; Android ${["locate", "best_guess"].includes(kind) ? "gives GPS only to the active profile. Allow location in Bungee there" : "may block or mute this"}`
                          : baseDesc;
                        return (
                        <button
                          className="action"
                          key={kind}
                          disabled={
                            busy ||
                            !device?.enrolled ||
                            (kind === "diagnostics" && pendingDiagnostics) ||
                            (PROFILE_COMMANDS.includes(kind) ? !profileCommandReady(kind) : ["locate", "best_guess"].includes(kind) ? !locationReady(kind) : !device.capabilities.includes(kind))
                          }
                          onClick={() =>
                            kind === "message" ? setModal("message") : send(kind)
                          }
                        >
                          <span className="action-icon">
                            <Icon size={20} />
                          </span>
                          <strong>{name}</strong>
                          <small>{desc}</small>
                          <ArrowRight className="action-arrow" size={15} />
                        </button>
                        );
                      })}
                    </div>
                    <p className="alarm-note">The updated phone app raises alarm volume temporarily and restores it afterward. Notification Stop requires unlock. Android interruption settings, system controls and hardware can still stop or suppress it.</p>
                    <details className="alarm-preview">
                      <summary>Preview alarm sound</summary>
                      <audio controls preload="none" src="/recovery-siren.wav" aria-label="Two-second siren preview" />
                      <p>Your browser plays one two-second cycle. The updated phone app repeats it for up to 30 seconds at maximum alarm volume, then restores the previous level. Older APKs use the earlier alarm tone.</p>
                    </details>
                    {device && (
                      <div className="secondary-actions">
                        <button
                          className="secondary"
                          disabled={
                            !device.capabilities.includes("stop_ringing") || busy
                          }
                          onClick={() => send("stop_ringing")}
                        >
                          <VolumeX size={14} />
                          Stop sound
                        </button>
                        <button
                          className="secondary"
                          disabled={
                            !profileCommandReady("clear_message") || busy
                          }
                          onClick={() => send("clear_message")}
                        >
                          Clear recovery message
                        </button>
                      </div>
                    )}
                  </div>
                </section>
                <section className="panel command-panel">
                  <div className="panel-heading">
                    <h2>Recent commands</h2>
                    <Activity size={17} />
                  </div>
                  {recentCommands
                    .slice(0, 20)
                    .map((c) => (
                      <div className="command-row" key={c.id}>
                        <span
                          className={`receipt ${c.status === "executed" ? "success" : ""}`}
                        >
                          {c.status === "executed" ? (
                            <Check size={15} />
                          ) : (
                            <RefreshCw size={15} />
                          )}
                        </span>
                        <div>
                          <strong>{device?.profiles_enabled && !(c.status === "held" && (c.hold_for ?? "active") === "active") ? `${nameOf(c.status === "held" ? c.hold_for! : c.device_id)} · ` : ""}{c.kind.replaceAll("_", " ")}</strong>
                          <small>
                            {ago(c.created)}
                            {c.status === "held" && ` · ${heldLabel(c.hold_for, nameOf)} · expires ${new Date(c.expires * 1000).toLocaleString()}`}
                            {c.result && ` · ${c.result}`}
                            {c.delivery_uncertain &&
                              " · No receipt: delivery or execution may have occurred."}
                            {c.receipt_received_at != null &&
                              c.receipt_received_at > c.expires &&
                              " · Confirmed after reconnect"}
                          </small>
                        </div>
                        {["pending","delivered","held"].includes(c.status) && <button className="secondary" disabled={busy} onClick={() => void cancelCommand(c)}>{c.status==="delivered"?"Stop retries":"Cancel"}</button>}
                        <span className={`command-status ${c.status}`}>
                          {c.delivery_uncertain
                            ? "Expired · unconfirmed"
                            : c.status === "delivered" ? "Offered · awaiting receipt" : c.status === "held" ? "queued" : c.status}
                        </span>
                      </div>
                    ))}
                  {recentCommands.length === 0 && (
                    <div className="empty-commands">
                      <Check size={22} />
                      <strong>No recent commands</strong>
                      <p>Command receipts will appear here.</p>
                    </div>
                  )}
                </section>
              </div>
              <PhoneDiagnostics key={device.id} phone={device} installations={profiles.filter(p => p.enrolled).map(p => ({ ...p, name: profileName(device, p.id) ?? p.name }))}
                request={diagnosticsRequest?.phoneId === device.id ? diagnosticsRequest : undefined} waiting={diagnosticsWaiting} onCancel={request => void cancelCommand(request)}
                now={serverNow()} busy={busy} release={release} onRun={id => void send("diagnostics", undefined, id)} />
              </> : <section className="panel care-card"><h2>No paired phones</h2><p>Add a phone to use recovery controls.</p></section>}
            </>
          )}
          {page === "Tunnels" && <TunnelView devices={active}/>}
          {page === "Tracking" && (
            <>
              <div className="tracking-tabs" role="group" aria-label="Tracking views">{["Current estimate","GPS history","IP observations","Check-ins","Sharing history"].map(tab=><button key={tab} aria-pressed={trackingTab===tab} className={trackingTab===tab?"primary":"secondary"} onClick={()=>setTrackingTab(tab)}>{tab}</button>)}</div>
              <label className="page-select" htmlFor="history-device">Phone
              <select
                id="history-device"
                value={device?.id || ""}
                onChange={(e) => setSelected(e.target.value)}
              >
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}{d.revoked?" · saved history":""}
                  </option>
                ))}
              </select></label>
              {device ? (
                trackingTab==="Sharing history"?<SharingHistory key={device.id} deviceId={device.id}/>:trackingTab==="Current estimate"?<CurrentTracking device={device}/>:<HistoryView key={`${device.id}-${trackingTab}`} device={device} initialKind={trackingTab==="IP observations"?"network":trackingTab==="Check-ins"?"state":"locations"} />
              ) : (
                <section className="panel history-panel">
                  Pair a phone to begin saving history.
                </section>
              )}
            </>
          )}
          {page === CAPTURES && <>
            <label className="page-select" htmlFor="capture-phone">Phone
              <select id="capture-phone" value={photoScope} onChange={e => setPhotoScope(e.target.value)}>
                <option value="">All phones</option>
                {devices.map(phone => <option key={phone.id} value={phone.id}>{phone.name}</option>)}
              </select>
            </label>
            <RecoveryCaptures key={photoScope} deviceId={photoScope || undefined} />
          </>}
          {page === "Device care" && (
            <>
              <label className="page-select" htmlFor="care-device">Phone
              <select
                id="care-device"
                value={device?.id || ""}
                onChange={(e) => setSelected(e.target.value)}
              >
                {active.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select></label>
              {device ? (
                <DeviceCare key={device.id} device={device} capabilities={device.capabilities} now={serverNow()} onViewSharing={() => { setTrackingTab("Sharing history"); setPage("Tracking"); }} />
              ) : (
                <section className="panel history-panel">
                  Pair a phone to configure recovery and review its reported
                  state.
                </section>
              )}
            </>
          )}
          {page === "Activity" && <ActivityLog phones={devices} refreshKey={commands.length} />}
          {page === "Pairing & history" && <>
            <DeviceRecords phones={devices} scope={recordsDevice} onScope={id => { setRecordsDevice(id); setProfileSetup(undefined); }}
              onManageProfiles={(phone, invite) => manageProfiles(phone.id, invite)}
              onReconnect={d=>{setRegistrationTarget(d);setWgKey("");setModal("reconnect");}}
              onDisconnect={d=>{setPairingTarget(d);setModal("disconnect");setError("");}}
              onRevoke={d=>{setPairingTarget(d);setModal("revoke");setError("");}}
              onEraseHistory={d=>{setClearTarget(d);setModal("clear_location");}}
              onEraseArchive={d=>{setRegistrationTarget(d);setModal("erase_archive");}}
              onRemoveKeys={d=>{setBindingTarget(d);setModal("purge_binding");setError("");}}
              onReissue={d=>{setName(d.name);setWgKey(d.wg_public_key||"");setPreviousWgKey("");setBundle("");setModal("enroll");}}
              onViewHistory={d=>{setSelected(d.id);setTrackingTab("Current estimate");setPage("Tracking");}}
              />
            {managedPhone && <div id="profile-management">
              <ProfileSetup key={profileSetup?.request} phone={managedPhone} phones={devices} invite={profileSetup?.invite} />
            </div>}
            {purgedBinding&&<section className="panel records-next"><Check size={19}/><span>Inactive pairing removed for {purgedBinding.name}. Saved history was kept.</span><button className="secondary" onClick={()=>{setName(purgedBinding.name);setWgKey("");setPreviousWgKey(purgedBinding.wg_public_key||"");setBundle("");setModal("enroll");}}>Create another invitation</button></section>}
          </>}
          {page === "Settings" && (
            <div className="settings-grid">
              <ServerUpdates/>
              <AppUpdates/>
              <MapManager/>
              <PasswordSettings onChanged={() => {
                window.dispatchEvent(new Event("bungee:session-expired"));
                setError("");
                setLoginNotice("Password changed. Sign in with your new password.");
              }} />
              <section className="panel settings-card">
                <ShieldCheck size={26} />
                <h2>Connection and storage</h2>
                <p>
                  The dashboard and device API use separate listeners. Device
                  requests are signed with phone-held keys, timestamped, and
                  protected against replay. Bungee sends only{" "}
                  its home API traffic to <code>10.77.0.1/32</code> through WireGuard.
                </p>
                <ul>
                  <li>
                    GPS, IP history, recovery photos and check-in logs stay until explicitly
                    erased using the erase options
                  </li>
                  <li>One-use enrollment expires in 10 minutes</li>
                  <li>Remote commands expire in 5 minutes</li>
                  <li>
                    No cloud push, external map/GeoIP lookups or network location.
                  </li>
                  <li>
                    Unique 256-bit WireGuard preshared key for each new phone
                  </li>
                  <li>Eight-hour administrator sessions</li>
                </ul>
                <div className="notice">
                  Physical GrapheneOS testing and an independent security audit
                  are still pending. Test recovery on your phone before relying on it.
                </div>
              </section>
              <section className="panel settings-card">
                <KeyRound size={26} />
                <h2>Device consent & management</h2>
                <p>
                  Pairing approves telemetry. Household recovery commands need
                  separate approval on the phone; remote locking also needs
                  optional Android administration. Device-owner enrollment and persistent restrictions are
                  disabled. Bungee uses app-contained WireGuard and leaves
                  Android’s VPN slot free. A separate Bungee recovery entry can
                  stop controls offline.
                </p>
                <p>
                  Theft photos need one-time approval on the phone and a running
                  camera service. Optional boot recovery needs separate Android
                  special access. Recovery messages use Android notifications;
                  their visibility follows the phone’s notification settings.
                </p>
                <button className="primary" onClick={()=>{setRecordsDevice("");setPage("Pairing & history");}}>Open pairing &amp; history <ArrowRight size={15}/></button>
              </section>
            </div>
          )}
          <footer className="main-footer">
            <span>
              <Heart size={13} />
              Bungee · Self-hosted device finder
            </span>
            <span>
              {lastRefresh
                ? `Updated ${new Date(lastRefresh).toLocaleTimeString()}`
                : "Connecting…"}
              <span className="footer-dot">·</span>Server storage
            </span>
          </footer>
        </main>
      </div>
      {toast && (
        <div className="toast" role="status">
          <Check size={18} />
          {toast}
          <button
            aria-label="Dismiss notification"
            onClick={() => setToast("")}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {modal && (
        <div className="modal-backdrop" onClick={close}>
          <section
            className={modal === "message" ? "modal message-modal" : modal === "enroll" || modal === "reconnect" ? "modal pairing-modal" : "modal"}
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="modal-close"
              aria-label="Close dialog"
              onClick={close}
            >
              <X size={20} />
            </button>
            {modal === "enroll" || modal === "reconnect" ? (
              <header className="pairing-header">
                <span className="icon-tile">{bundle ? <QrCode size={23} /> : <Smartphone size={23} />}</span>
                <h2 id="modal-title">{bundle ? "Scan your invitation" : modal === "reconnect" ? "Reconnect phone" : "Pair a phone"}</h2>
              </header>
            ) : <>
              <span className="icon-tile"><ShieldCheck size={25} /></span>
              <h2 id="modal-title">
                {modal === "message"
                  ? "Leave a recovery message"
                  : modal === "clear_location"
                    ? "Erase this saved history?"
                    : modal === "disconnect" ? "Disconnect this phone?"
                    : modal === "revoke"
                      ? "Revoke access and erase saved data?"
                      : modal === "erase_archive" ? "Delete this phone record and history?" : modal === "purge_binding" ? "Remove this inactive pairing?" : "Pairing instructions"}
              </h2>
            </>}
            {modal === "enroll" && !bundle && (
              <form onSubmit={enroll} onChange={() => setPairingError("")}>
                <fieldset disabled={busy} className="pairing-fields">
                  <div>
                    <label htmlFor="device-name">Device name</label>
                    <input id="device-name" autoFocus required maxLength={60} placeholder="e.g. Avery’s Pixel"
                      value={name} onChange={e => setName(e.target.value)} />
                  </div>
                  <PairingKeyField id="wg-key" label="WireGuard public key" value={wgKey} disabled={busy} onChange={setWgKey} />
                  {previousWgKey && <div className="previous-key">
                    Only reuse the previous key if it still matches the one on the phone.
                    <button type="button" className="text-button" onClick={() => { setWgKey(previousWgKey); setPairingError(""); }}>Use previous phone key</button>
                  </div>}
                </fieldset>
                {devices.some(d => !d.enrolled && !d.revoked && d.wg_public_key && d.wg_public_key === wgKey.trim()) &&
                  <p className="pairing-reissue">Creating a new invitation invalidates the previous invitation and tunnel secret for this key.</p>}
                {pairingError && <PairingError message={pairingError} />}
                <footer className="pairing-footer">
                  <span><Clock3 size={15} />Expires in 10 minutes</span>
                  <button className="primary" disabled={busy}>Create invitation <ArrowRight size={17} /></button>
                </footer>
              </form>
            )}
            {modal === "enroll" && bundle && (
              <>
                <p>
                  On <strong>{name}</strong>, open Bungee and tap <strong>Scan invitation</strong>. Review what you’ll share before you approve. This invitation expires in 10 minutes.
                </p>
                <InvitationQr text={bundle} alt="One-time Bungee enrollment QR code" />
                <button
                  className="primary full"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(bundle);
                      setToast(
                        "Enrollment copied. Paste it only into your phone.",
                      );
                    } catch {
                      setError(
                        "Clipboard is unavailable. Select the enrollment text below.",
                      );
                    }
                  }}
                >
                  <Clipboard size={17} />
                  Copy invitation
                </button>
                <details>
                  <summary>Show invitation text</summary>
                  <textarea
                    readOnly
                    aria-label="Enrollment bundle"
                    value={bundle}
                  />
                </details>
                <p className="fine">
                  Keep the QR code and text private. Both contain a long-lived WireGuard preshared key.
                </p>
              </>
            )}
            {modal==="erase_archive"&&registrationTarget&&<><p>Permanently delete this phone record and all saved GPS, IP history, photos and check-ins for <strong>{registrationTarget.name}</strong>? This does not change the phone and cannot be undone from the manager.</p><button className="primary danger full" disabled={busy} onClick={async()=>{setBusy(true);setError("");try{await api(`/devices/${registrationTarget.id}/archive`,{method:"DELETE"});setModal(null);setRegistrationTarget(null);setRecordsDevice("");await load();setToast("Saved archive erased.")}catch(e){setError((e as Error).message)}finally{setBusy(false)}}}>Delete phone record & history</button></>}
            {modal==="reconnect"&&registrationTarget&&<form onSubmit={e => enroll(e, registrationTarget)}>
              <p>Use the current public key from <strong>{registrationTarget.name}</strong>. Creating a new invitation disables the old connection immediately and keeps the saved history.</p>
              <PairingKeyField id="replacement-key" label="WireGuard public key" value={wgKey} disabled={busy} onChange={value => {setWgKey(value);setPairingError("");}} />
              {pairingError && <PairingError message={pairingError} />}
              <footer className="pairing-footer">
                <button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
                <button className="primary" disabled={busy}>Create replacement invitation</button>
              </footer>
            </form>}
            {modal === "message" && (
              <form
                className="message-composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send("message", message);
                }}
              >
                <div className="message-editor">
                <p>
                  A high-priority notification for {waits ? manualProfile ? nameOf(manualProfile.id) : "the active profile" : targetName ?? device?.name}. {waits && `${timing!.button}. `}It can appear
                  as a heads-up banner or on the lock screen when Android allows it.
                  Unlock controls stay available.
                </p>
                <label htmlFor="recovery-message">Recovery message</label>
                <textarea
                  id="recovery-message"
                  required
                  autoFocus
                  maxLength={240}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="If you find this phone, please call…"
                />
                <small>{message.length}/240 characters</small>
                <button className="primary full" disabled={busy || !profileCommandReady("message")}>
                  <MessageSquare size={17} />
                  Queue message
                </button>
                <p className="fine">Up to 240 characters. You can clear the message remotely; the phone can dismiss it after local unlock. Notification permission and privacy settings still apply.</p>
                </div>
                <RecoveryMessagePreview message={message} />
              </form>
            )}
            {modal === "clear_location" && (
              <>
                <p>
                  Erase GPS history, IP observations, recovery photos, check-in logs, the
                  last diagnostics report, and the last-known location for {clearTarget?.name}? The phone stays
                  paired. New fixes can appear while sharing is enabled; older
                  queued fixes will not restore erased history.
                </p>
                <p>
                  To stop future location updates, turn off location sharing on
                  the phone.
                </p>
                <button
                  className="primary danger full"
                  disabled={busy || !clearTarget}
                  onClick={clearLocation}
                >
                  Erase saved history
                </button>
              </>
            )}
            {modal === "disconnect" && pairingTarget && <>
              <p>Disconnect <strong>{pairingTarget.name}</strong>? This removes its current server access and pending commands. Saved GPS, photos and check-ins stay available. Reconnecting needs a fresh invitation.</p>
              <p>This action does not uninstall the phone app.</p>
              <div className="record-confirm-actions"><button className="secondary" disabled={busy} onClick={()=>setModal(null)}>Cancel</button><button className="primary" disabled={busy} onClick={async()=>{
                setBusy(true);setError("");try{await api(`/devices/${pairingTarget.id}/disconnect`,{method:"POST",body:"{}"});setModal(null);setToast("Phone disconnected. Saved GPS and history were kept.");await load();}catch(e){setError((e as Error).message);}finally{setBusy(false)}
              }}>Disconnect · keep history</button></div>
            </>}
            {modal === "revoke" && pairingTarget && <>
              <p>Permanently erase saved data for <strong>{pairingTarget.name}</strong> and revoke its server access?</p>
              <ul className="record-delete-list"><li>GPS history and last-known location</li><li>IP observations and check-ins</li><li>Recovery photos</li><li>Pending commands and current connection access</li></ul>
              <p>This cannot be undone from the manager. The phone app and Android permissions are unchanged.</p>
              <div className="record-confirm-actions"><button className="secondary" disabled={busy} onClick={()=>setModal(null)}>Cancel</button><button className="primary danger" disabled={busy} onClick={revoke}>Revoke &amp; erase data</button></div>
            </>}
            {modal === "purge_binding" && bindingTarget && <>
              <p>Release the inactive connection binding for <strong>{bindingTarget.name}</strong>? Its saved GPS, last position and history remain available. Old invitations and connection secrets will not work again.</p>
              <p>Your phone is unchanged. Keep its current keys or generate new ones in Bungee’s Pairing &amp; recovery screen. A fresh invitation is always required.</p>
              <button className="primary danger full" disabled={busy} onClick={async () => {
                const target = bindingTarget;
                setBusy(true); setError("");
                try {
                  await api(`/devices/${target.id}/binding`, {method:"DELETE"});
                  await load();
                  setName(target.name); setWgKey(""); setPreviousWgKey(target.wg_public_key || ""); setBundle("");
                  setPurgedBinding(target);setBindingTarget(null); setModal(null);
                  setToast("Inactive binding released. Saved history is retained; the phone is unchanged.");
                } catch(e) { setError((e as Error).message); }
                finally { setBusy(false); }
              }}>Remove inactive pairing</button>
            </>}
            {modal === "help" && (
              <>
                <p>
                  1. Deploy the Docker stack and set a public WireGuard UDP
                  endpoint.
                </p>
                <p>
                  2. Open Bungee on Android and tap “Copy public key.”
                </p>
                <p>
                  3. Choose “Add a device,” enter a name and paste the public key. Create an invitation and scan it on the phone.
                </p>
                <p>
                  4. Approve location permissions. Start sharing from the phone.
                </p>
                <div className="notice">
                  Bungee shares only through your server. It cannot find a
                  powered-off phone, bypass GrapheneOS permissions, or use
                  Apple’s crowdsourced Find My network.
                </div>
              </>
            )}
            {["clear_location","purge_binding","erase_archive"].includes(modal)&&<button className="secondary record-cancel" disabled={busy} onClick={close}>Cancel</button>}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
type HistoryRecord = Partial<Location> & {
  imported_at?:number;
  received_at: number;
  id?: number;
  battery?: number;
  charging?: boolean;
  device_owner?: boolean;
  ip?: string;
  geoip?: NetworkObservation["geoip"];
};
const TABLE_ROWS = 200;
const localDateTime = (time: number) => {
  const d = new Date(time);
  return new Date(time - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
};
function HistoryView({ device, initialKind="locations" }: { device: Device; initialKind?:string }) {
  const lastSaved = device.last_location?.observed_at ?? device.telemetry?.location?.observed_at;
  const initialFrom = Math.max(0, Math.min(Date.now(), initialKind === "locations" && lastSaved ? lastSaved * 1000 : Date.now()) - 86400000);
  const [from, setFrom] = useState(() => localDateTime(initialFrom));
  const [to, setTo] = useState(() => localDateTime(Date.now() + 60000));
  const [kind, setKind] = useState(initialKind);
  const [source,setSource]=useState("all");
  const [recurrence, setRecurrence] = useState("all"),
    [minutes, setMinutes] = useState(5),
    [daily, setDaily] = useState("09:00"),
    [tolerance, setTolerance] = useState(15);
  const [timezone, setTimezone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  );
  const [range, setRange] = useState(() => ({
    from: Math.floor(initialFrom / 1000),
    to: Math.floor(Date.now() / 1000) + 120,
    kind: initialKind,
    source: "all",
    recurrence: "all",
    minutes: 5,
    daily: "09:00",
    tolerance: 15,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  }));
  const [records, setRecords] = useState<HistoryRecord[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [chosen, setChosen] = useState<HistoryRecord | null>(null);
  // Until someone picks a record, the map frames the whole trail instead of zooming in on the newest point.
  const [picked, setPicked] = useState(false);
  const [visible, setVisible] = useState(TABLE_ROWS);
  const [progress, setProgress] = useState<{ loaded: number; goal: number | null } | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [exportStarted, setExportStarted] = useState(false);
  const request = useRef<AbortController | null>(null);
  const followLatest = useRef(true);
  const loadedTo = useRef(range.to);
  const endpoint = (before?: number | null, until = loadedTo.current, count = false) =>
    `/devices/${device.id}/history?${new URLSearchParams({ from: String(range.from), to: String(until), kind: range.kind, source: range.kind==="locations"?range.source:"all", limit: String(PAGE_SIZE), ...(range.recurrence === "interval" ? { every: String(range.minutes * 60) } : range.recurrence === "daily" ? { daily: range.daily, timezone: range.timezone, tolerance: String(range.tolerance * 60) } : {}), ...(before ? { before: String(before) } : {}), ...(count ? { total: "true" } : {}) })}`;
  const readPage = (signal: AbortSignal, before: number | null, count: boolean, until?: number) =>
    withDeadline(signal, limited => api<HistoryPage<HistoryRecord>>(endpoint(before, until, count), { signal: limited }));
  useEffect(() => {
    const abort = new AbortController();
    request.current = abort;
    setBusy(true);
    setProgress(null);
    setError("");
    setRecords([]);
    setChosen(null);
    setPicked(false);
    setVisible(TABLE_ROWS);
    setNext(null);
    let loading = false, refreshes = 0;
    let loaded: HistoryPage<HistoryRecord> = { records: [], next_before: null };
    const key = (record: HistoryRecord) => (range.kind === "state" ? record.id : record.observed_at)!;
    async function refresh(initial = false) {
      if (loading) return;
      loading = true;
      const until = followLatest.current ? Math.floor(Date.now() / 1000) + 120 : range.to;
      try {
        const page = (before: number | null, count = false) => readPage(abort.signal, before, count, until);
        // Most refreshes read only the newest page. Once a minute the whole range is read again, because
        // fixes sent after an outage can be older than that page.
        const merged = initial || ++refreshes % 4 === 0 ? null : mergeNewest(loaded, await page(null), key);
        const data: HistoryPage<HistoryRecord> & { failed?: Error } = merged ?? await loadPages(page, null, (loaded, goal) => { if (initial && !abort.signal.aborted) setProgress({ loaded, goal }); });
        if (abort.signal.aborted) return;
        const failed = data.failed;
        if (failed && !initial) throw failed;
        loaded = { records: data.records, next_before: data.next_before, total: data.total };
        setTotal(data.total ?? null);
        loadedTo.current = until;
        if (followLatest.current) setTo(localDateTime(until * 1000));
        setRecords(data.records);
        setNext(data.next_before);
        setChosen(old => data.records.find(record => old && key(record) === key(old)) || data.records[0] || null);
        setError(failed?.message ?? "");
      } catch (e) {
        if (!abort.signal.aborted) setError((e as Error).message);
      } finally {
        loading = false;
        if (initial && !abort.signal.aborted) setBusy(false);
      }
    }
    void refresh(true);
    const timer = window.setInterval(() => { if (followLatest.current) void refresh(); }, 15000);
    return () => { window.clearInterval(timer); abort.abort(); request.current?.abort(); };
  }, [device.id, range]);
  async function more() {
    // Keep the selected time range and loaded pages stable while browsing older fixes.
    followLatest.current = false;
    if (visible < records.length) return setVisible(visible + TABLE_ROWS);
    await loadEarlier();
    setVisible(visible + TABLE_ROWS);
  }
  async function loadEarlier() {
    followLatest.current = false;
    request.current?.abort();
    const abort = new AbortController();
    request.current = abort;
    const signal = abort.signal;
    setBusy(true);
    setProgress(null);
    setError("");
    try {
      const data = await loadPages((before, count) => readPage(signal, before, count), next, (loaded, goal) => { if (!signal.aborted) setProgress({ loaded, goal }); });
      if (signal.aborted) return;
      setRecords((old) => [...old, ...data.records]);
      setTotal(data.total == null ? null : records.length + data.total);
      setNext(data.next_before);
      setError(data.failed?.message ?? "");
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  function download() {
    const a = document.createElement("a");
    a.href = `/api${endpoint().replace("/history?", "/history.csv?")}`;
    a.download = `bungee-history-${range.kind}.csv`;
    a.click();
    setExportStarted(true);
  }
  const points = useMemo(() => records
    .filter((r): r is HistoryRecord & { latitude: number; longitude: number } =>
      r.latitude !== undefined && r.longitude !== undefined)
    .reverse(), [records]);
  const displayTrail = useMemo(() => gpsTrail(points), [points]);
  const oldest = records.at(-1);
  // Earlier records add to those already on the page, so the count carries on from them.
  const count = progress && (records.length + progress.loaded).toLocaleString();
  const loadingText = <><LoaderCircle className="spin" size={18} aria-hidden="true" /> Loading saved history…{progress && (progress.goal === null ? ` ${count} records so far` : ` ${count} of ${(records.length + progress.goal).toLocaleString()} records`)}</>;
  return (
    <section className="panel history-panel">
      <div className="panel-heading">
        <h2>
          <History size={18} />
          Saved history
        </h2>
        <span className="subtle">UNTIL YOU ERASE IT</span>
      </div>
      <HistoryImport key={device.id} deviceId={device.id} onImported={(from,to)=>{followLatest.current=false;setRange({...range,kind:"locations",source:"all",recurrence:"all",from,to});window.dispatchEvent(new Event("bungee:refresh"));}}/>
      <p className="fine">Saved records stay on this server while the phone is offline. The latest view refreshes as queued fixes arrive after reconnection.</p>
      <button type="button" className="text-button" disabled={busy} onClick={() => {
        followLatest.current = true;
        const until = Math.floor(Date.now() / 1000) + 120;
        setFrom(localDateTime(0)); setTo(localDateTime(until * 1000));
        setKind(initialKind); setSource("all"); setRecurrence("all");
        setRange({ ...range, from: 0, to: until, kind: initialKind, source: "all", recurrence: "all" });
      }}>Show all saved history</button>
      <form
        className="history-filters"
        onChange={() => { followLatest.current = false; }}
        onSubmit={(e) => {
          e.preventDefault();
          const start = Date.parse(from) / 1000,
            end = Date.parse(to) / 1000;
          if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
            setError("Choose a valid start and end time.");
            return;
          }
          if (recurrence === "interval" && (end - start > 366 * 86400 || Math.floor((end - start) / (minutes * 60)) + 1 > 10000)) {
            setError("Interval history allows up to 366 days and 10,000 time buckets. Choose a shorter range or wider interval.");
            return;
          }
          followLatest.current = false;
          setRange({
            from: Math.floor(start),
            to: Math.floor(end),
            kind,
            source:kind==="locations"?source:"all",
            recurrence,
            minutes,
            daily,
            tolerance,
            timezone,
          });
        }}
      >
        <label>
          From (local time)
          <input
            aria-label="History from"
            type="datetime-local"
            required
            value={from}
            disabled={busy}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          To (local time)
          <input
            aria-label="History to"
            type="datetime-local"
            required
            value={to}
            disabled={busy}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <label>
          Records
          <select
            aria-label="History records"
            value={kind}
            disabled={busy}
            onChange={(e) => setKind(e.target.value)}
          >
            <option value="locations">GPS fixes</option>
            <option value="network">IP observations &amp; GeoIP</option>
            <option value="state">Device check-ins</option>
          </select>
        </label>
        {kind==="locations" && <label>Collection source<select aria-label="GPS collection source" value={source} onChange={e=>setSource(e.target.value)}><option value="all">All GPS</option><option value="passive">Passive samples</option><option value="homing">Requested homing</option><option value="haste">Lost mode · haste</option><option value="best_guess">Best-guess bursts</option></select></label>}
        <label>
          Show records
          <select
            aria-label="History recurrence"
            value={recurrence}
            disabled={busy}
            onChange={(e) => setRecurrence(e.target.value)}
          >
            <option value="all">Every saved record</option>
            <option value="interval">One per interval</option>
            <option value="daily">Every day at a time</option>
          </select>
        </label>
        {recurrence === "interval" && (
          <label>
            Interval
            <select
              aria-label="History interval"
              value={
                minutes === 5 || minutes === 60 ? String(minutes) : "custom"
              }
              disabled={busy}
              onChange={(e) =>
                setMinutes(
                  e.target.value === "custom" ? 15 : Number(e.target.value),
                )
              }
            >
              <option value="5">Every 5 minutes</option>
              <option value="60">Every hour</option>
              <option value="custom">Custom</option>
            </select>
          </label>
        )}
        {recurrence === "interval" && (
          <label>
            Minutes
            <input
              aria-label="History interval minutes"
              type="number"
              min={1}
              max={1440}
              required
              value={minutes}
              disabled={busy}
              onChange={(e) => setMinutes(Number(e.target.value))}
            />
          </label>
        )}
        {recurrence === "daily" && (
          <>
            <label>
              Daily time
              <input
                aria-label="History daily time"
                type="time"
                required
                value={daily}
                disabled={busy}
                onChange={(e) => setDaily(e.target.value)}
              />
            </label>
            <label>
              Timezone
              <input
                aria-label="History timezone"
                value={timezone}
                required
                maxLength={80}
                disabled={busy}
                onChange={(e) => setTimezone(e.target.value)}
              />
            </label>
            <label>
              Within ± minutes
              <input
                aria-label="History daily tolerance"
                type="number"
                min={0}
                max={120}
                required
                value={tolerance}
                disabled={busy}
                onChange={(e) => setTolerance(Number(e.target.value))}
              />
            </label>
          </>
        )}
        <button className="primary" disabled={busy}>
          Look up history
        </button>
        <button
          className="secondary"
          type="button"
          disabled={busy || !records.length}
          onClick={download}
        >
          <Download size={16} />
          Export CSV
        </button>
      </form>
      {exportStarted && <p className="fine" role="status">CSV streams directly to your browser. Cancel in its Downloads panel. Exports stop after five minutes; use a smaller time range if needed.</p>}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <p className="fine">
        {range.recurrence === "interval"
          ? `Showing the newest saved record in each ${range.minutes}-minute interval, anchored at the start of this range. Empty intervals remain gaps. Limit: 366 days and 10,000 buckets per lookup.`
          : range.recurrence === "daily"
            ? `Showing the closest saved record within ±${range.tolerance} minutes of ${range.daily} in ${range.timezone}, up to 366 days. Missing spring-forward times are skipped; repeated fall-back times use the first occurrence.`
            : busy || error
              ? ""
              : next === null
              ? "Showing every saved record in this range."
              : "This range holds more records than are loaded."}{" "}
        Recurrence changes this lookup and its CSV export; all original records
        stay saved.
      </p>
      {busy && <p className="history-loading" role="status">{loadingText}</p>}
      {!busy && !error && !records.length && (
        <p>
          No saved records in this time range. Offline phones upload queued GPS
          fixes when they reconnect.
        </p>
      )}
      {next !== null && oldest && (
        <div className="notice history-partial" role="status">
          <span>Only the newest {records.length.toLocaleString()} {total !== null && `of ${total.toLocaleString()} `}records of this range are loaded, back to {new Date((range.kind === "state" ? oldest.received_at : oldest.observed_at!) * 1000).toLocaleString()}. Anything earlier is saved but not shown.</span>
          <button type="button" className="secondary" disabled={busy} onClick={() => void loadEarlier()}>Load earlier records</button>
        </div>
      )}
      {range.kind === "locations" && points.length > 0 && (
        <>
          <div className="trail-caption">
            GPS HISTORY · {points.length.toLocaleString()} {points.length === 1 ? "POINT" : "POINTS"} · LOCAL DATA ONLY
          </div>
          <PrivateMap
            points={points as Location[]}
            selected={chosen as Location | null}
            fitTrail={!picked}
            label="OpenStreetMap GPS history"
          />

          {displayTrail.ignored > 0 && <p className="fine">{displayTrail.ignored} uncertain fix{displayTrail.ignored === 1 ? "" : "es"} omitted from visual trail; raw records remain available below and in CSV.</p>}
          {displayTrail.points.length === 0 && <p className="fine">No reliable GPS fixes to plot in this range.</p>}
          {chosen && (
            <p className="history-selection">
              Selected: {new Date(chosen.observed_at! * 1000).toLocaleString()}{" "}
              · {chosen.latitude!.toFixed(6)}, {chosen.longitude!.toFixed(6)} ·
              ±{Math.round(chosen.accuracy!)} m
            </p>
          )}
          <p className="fine">
            Lines connect only plausible nearby fixes; gaps remain open and lines do not prove a traveled route. Accuracy is reported by the phone.
          </p>
        </>
      )}
      {range.kind === "network" && chosen && (
        <>
          <NetworkCard network={chosen as NetworkObservation} />
          {chosen.geoip?.latitude != null && (
            <PrivateMap
              points={[]}
              network={chosen as NetworkObservation}
              label="Historical approximate IP location"
            />
          )}
        </>
      )}
      {records.length > 0 && (
        <div className="history-table-wrap">
          <table className="history-table">
            <thead>
              <tr>
                {range.kind === "locations" ? (
                  <>
                    <th>Observed</th>
                    <th>Coordinates</th>
                    <th>Uncertainty</th><th>Collection</th>
                    <th>Received</th>
                  </>
                ) : range.kind === "network" ? (
                  <>
                    <th>Observed</th>
                    <th>Connection IP</th>
                    <th>Approximate area</th>
                    <th>Database radius</th>
                  </>
                ) : (
                  <>
                    <th>Received</th>
                    <th>Battery</th>
                    <th>Charging</th>
                    <th>Mode</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {records.slice(0, visible).map((r) => (
                <tr key={range.kind !== "state" ? r.observed_at : r.id}>
                  {range.kind === "locations" ? (
                    <>
                      <td>
                        <button
                          className="text-button"
                          onClick={() => { setChosen(r); setPicked(true); }}
                        >
                          {new Date(r.observed_at! * 1000).toLocaleString()}
                        </button>
                      </td>
                      <td>
                        {r.latitude!.toFixed(6)}, {r.longitude!.toFixed(6)}
                      </td>
                      <td>±{Math.round(r.accuracy!)} m</td><td>{(r.source||"passive").replaceAll("_"," ")} · {r.samples||1} samples{r.imported_at&&<small className="vpn-note">Restored from CSV</small>}{r.system_vpn&&<small className="vpn-note">System VPN · IP estimate uncertain</small>}</td>
                      <td>{new Date(r.received_at * 1000).toLocaleString()}</td>
                    </>
                  ) : range.kind === "network" ? (
                    <>
                      <td>
                        <button
                          className="text-button"
                          onClick={() => { setChosen(r); setPicked(true); }}
                        >
                          {new Date(r.observed_at! * 1000).toLocaleString()}
                        </button>
                      </td>
                      <td>{r.ip}</td>
                      <td>{geoLabel(r.geoip)}</td>
                      <td>
                        {r.geoip?.accuracy_radius_km
                          ? `${r.geoip.accuracy_radius_km} km`
                          : "Unknown"}
                      </td>
                    </>
                  ) : (
                    <>
                      <td>{new Date(r.received_at * 1000).toLocaleString()}</td>
                      <td>{r.battery}%</td>
                      <td>{r.charging ? "Yes" : "No"}</td>
                      <td>{r.device_owner ? "Managed" : "Personal"}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {records.length > visible && <p className="fine">The table lists the newest {visible.toLocaleString()} of {records.length.toLocaleString()} loaded records.{range.kind === "locations" ? " The map uses all of them." : ""}</p>}
      {(records.length > visible || next !== null) && (
        <button className="secondary" disabled={busy} onClick={more}>
          Load older records
        </button>
      )}
      {busy && records.length > 0 && (
        // The other notice is above the map, out of sight from this button.
        <p className="history-loading" aria-hidden="true">{loadingText}</p>
      )}
      <p className="fine">
        GPS time is when the fix was observed. Received time is when your server
        stored it. Check-in battery values describe receipt time, not a
        backfilled GPS observation.
      </p>
    </section>
  );
}
function connectionLabel(d:Device) { const h=d.management?.connection_health; return h?`${({wifi:"Wi-Fi",cellular:"Cellular",ethernet:"Ethernet",vpn:"System VPN",offline:"No network",other:"Other connection"} as Record<string,string>)[h.connection]||"Unknown"} · reported ${ago(h.reported_at)}`:"Connection type not yet reported"; }
function TunnelView({devices}:{devices:Device[]}) {
 return <section className="tunnel-grid">{devices.map(d=>{const h=d.management?.connection_health;return <section className="panel care-card" key={d.id}><h2>{d.name} · {online(d)?"Reachable":"No recent contact"}</h2><p>Overlay {d.address} · {connectionLabel(d)}</p><dl className="care-health"><div><dt>Last signed contact</dt><dd>{ago(d.last_contact??d.last_seen)}</dd></div><div><dt>Last API round trip</dt><dd>{h?.last_rtt_ms!=null?`${h.last_rtt_ms} ms`:"Not reported"}</dd></div><div><dt>Smoothed round trip / jitter</dt><dd>{h?`${h.mean_rtt_ms} / ${h.jitter_ms} ms`:"Not reported"}</dd></div><div><dt>API probes succeeded</dt><dd>{h&&h.attempts?`${h.succeeded}/${h.attempts} (${(h.succeeded/h.attempts*100).toFixed(1)}%)`:"Not reported"}</dd></div><div><dt>Signal strength</dt><dd>{h?.signal_dbm!=null?`${h.signal_dbm} dBm`:"Android did not provide it"}</dd></div></dl><p className="fine">Signed application probes over Bungee’s tunnel. Counts reset with the phone process{h?` · since ${new Date(h.since*1000).toLocaleString()}`:""}. These are not ICMP packet-loss measurements; the last report can be stale while offline.</p>{h?.system_vpn&&<p className="notice">System VPN reported: GeoIP may describe its exit. Satellite GPS is unaffected by VPN routing.</p>}</section>})}{devices.length===0&&<p>Pair a phone to see tunnel measurements.</p>}</section>;
}
function CurrentTracking({device}:{device:Device}) {
 const [points,setPoints]=useState<Location[]>([]),[error,setError]=useState("");
 useEffect(()=>{const abort=new AbortController();const load=()=>{const to=Math.floor(Date.now()/1000)+120;api<{records:Location[]}>(`/devices/${device.id}/history?from=${to-720}&to=${to}&kind=locations&limit=200`,{signal:abort.signal}).then(r=>setPoints(r.records)).catch(e=>{if(!abort.signal.aborted)setError(e.message);});};load();const timer=setInterval(load,15000);return()=>{abort.abort();clearInterval(timer);};},[device.id]);
 const estimate=currentEstimate(points)||device.last_location||device.telemetry?.location||savedPosition(points);
 const h=device.management?.connection_health;
 return <section className="panel care-card"><h2>{device.name} · last known position</h2>{error&&<p role="alert">{error}</p>}<PrivateMap points={estimate?[estimate]:[]} selected={estimate} network={device.network} label={`${device.name} current estimate`}/>{estimate?<p>{estimate.latitude.toFixed(6)}, {estimate.longitude.toFixed(6)} · uncertainty ±{Math.round(estimate.accuracy??0)} m · observed {ago(estimate.observed_at??null)}{"samples" in estimate?` · ${estimate.samples} contributing samples`:""}</p>:<p>No saved GPS position is available for this device yet.</p>}{estimate&&uncertainPosition(estimate)&&<p className="notice">The saved point has broad or unknown uncertainty. It remains visible for reference; it is not a precise current position.</p>}<p className="fine">Recent stationary fixes use an accuracy-weighted average with an accuracy floor. Moving phones keep their latest position. Averaging reduces jitter; correlated GPS errors can still place the phone outside this estimate. Use Best guess on the device page to request a longer burst.</p>{h?.system_vpn&&<p className="notice">GeoIP confidence: low · system VPN reported. The IP area may be a VPN exit. VPN use does not reduce satellite GPS accuracy.</p>}</section>;
}
function LocationView({ device }: { device?: Device }) {
  const loc = device?.last_location||device?.telemetry?.location;
  return (
    <>
      {loc || device?.network?.geoip?.latitude != null ? (
        <PrivateMap
          points={loc ? [loc] : []}
          selected={loc}
          network={device?.network}
          label="Last-known GPS and approximate IP location"
        />
      ) : (
        <div className="map">
          <div className="map-placeholder">
            <span>
              <MapPin size={25} />
            </span>
            <strong>
              {device
                ? "Waiting for a location"
                : "Their next adventure starts here."}
            </strong>
            <small>
              {device
                ? "The phone needs location permission and a connection home."
                : "Pair a phone to see its last-known coordinates."}
            </small>
          </div>
        </div>
      )}
      {loc && (
        <p className="gps-coordinate">
          GPS: {loc.latitude.toFixed(6)}, {loc.longitude.toFixed(6)} · ±
          {Math.round(loc.accuracy)} m
        </p>
      )}
      <NetworkCard network={device?.network} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
