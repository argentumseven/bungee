export type CameraReport = {
  /** The phone's local theft-photo opt-in. Absent from apps older than 1.1.27. */
  enabled?: boolean | null;
  armed: boolean;
  status?: string;
  reported_at?: number;
};

/** A phone connects every 15 seconds to 30 minutes depending on its connection profile. */
export const CAMERA_STALE_SECONDS = 180;

/**
 * Describes theft-photo protection from one installation's last report. The opt-in decides
 * whether protection is on; "armed" only says the camera service was ready. An old report is
 * labelled as such, because the phone can be disarmed while it is not connecting.
 */
export function cameraProtection(camera: CameraReport | null | undefined, reportAt: number | null | undefined, now: number, staleAfter = CAMERA_STALE_SECONDS): { tone: "ok" | "attention" | "neutral"; label: string; detail: string } {
  if (!camera) return { tone: "neutral", label: "Not reported", detail: "Check the app version and theft-photo settings on the phone." };
  const age = reportAt == null ? null : Math.max(0, now - reportAt);
  const stale = age == null || age > staleAfter;
  const since = age == null ? "" : age < 3600 ? ` ${Math.round(age / 60)} min ago` : ` at ${new Date(reportAt! * 1000).toLocaleString()}`;
  const staleNote = stale ? ` Last report${since}. The phone may have changed this since; it is shown again at its next connection.` : "";
  const status = camera.status ? ` ${camera.status}.` : "";
  if (camera.enabled === false) return { tone: "neutral", label: stale ? "Off at last report" : "Off on the phone", detail: `Theft photos are not enabled in this profile.${staleNote}` };
  if (camera.armed) return { tone: stale ? "attention" : "ok", label: stale ? "Armed at last report" : "Armed", detail: `${status.trim()}${staleNote}`.trim() };
  if (camera.enabled === true) return { tone: "attention", label: stale ? "Enabled, not armed at last report" : "Enabled, not armed", detail: `Enabled on the phone, but the camera service is not ready.${status}${staleNote}` };
  return { tone: "neutral", label: stale ? "Not armed at last report" : "Not armed", detail: `${status.trim()} This app version does not report whether theft photos are enabled.${staleNote}`.trim() };
}
