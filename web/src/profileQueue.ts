import { elapsed } from "./freshness.ts";

export type Focus = { state: "active"; id: string; since_ms: number | null } | { state: "switching" | "unknown" };
export type QueuePhone = {
  id: string;
  profiles_enabled?: boolean;
  focus?: Focus;
  last_active?: { id: string; at: number } | null;
  /** Whether any installation of the phone checked in within its window. */
  connected?: boolean;
};
export type Timing = { now: boolean; button: string; detail: string };

/** Android runs a profile's GPS, camera and notifications only while that profile is on screen. */
const WAIT = "It waits up to 24 hours and can be canceled under Recent commands.";

/**
 * When a request for `choice` ("active" or one installation's id) will run, in words shown before
 * it is sent. The server makes the same decision: confirmed in front runs now, anything else waits.
 */
export function requestTiming(phone: QueuePhone, choice: string, name: (id: string) => string, now: number): Timing {
  if (!phone.profiles_enabled) return { now: true, button: "Run now", detail: "Runs at the phone's next check-in." };
  const focus = phone.focus ?? { state: "unknown" };
  // A profile from before foreground reports still counts as in front when it is the only one checking in.
  const active = focus.state === "active" ? focus.id : undefined;
  if (choice !== "active") {
    if (choice === active) return { now: true, button: `Run now in ${name(choice)}`, detail: `${name(choice)} is the active profile, so this runs at its next check-in.` };
    return {
      now: false,
      button: `Run when ${name(choice)} is active`,
      detail: `${name(choice)} is not the active profile. This runs as soon as ${name(choice)} is in front on the phone; switch to it to run it sooner. ${WAIT}`,
    };
  }
  if (active) return { now: true, button: `Run now in ${name(active)}`, detail: `Runs in ${name(active)}, the active profile.` };
  if (focus.state === "switching") return { now: false, button: "Run when the switch finishes", detail: `Android is switching profiles. This runs in whichever profile is in front once the switch is reported. ${WAIT}` };
  const guess = phone.last_active ? ` Probably ${name(phone.last_active.id)}, last active ${elapsed(Math.max(0, now - phone.last_active.at))}.` : "";
  if (phone.connected) return {
    now: false,
    button: "Run when a profile is in front",
    detail: `The phone is connected, but no profile has reported being in front. This runs in the next profile that does.${guess} ${WAIT}`,
  };
  return {
    now: false,
    button: "Run when the phone reconnects",
    detail: `No profile has checked in recently. This runs when the phone reconnects, in whichever profile is in front.${guess} ${WAIT}`,
  };
}

/** How a held request in Recent commands reads. */
export const heldLabel = (holdFor: string | null | undefined, name: (id: string) => string) =>
  !holdFor || holdFor === "active" ? "Waiting for the phone's active profile" : `Waiting for ${name(holdFor)} to be active`;

/** The confirmation after a request was queued instead of sent. */
export const heldToast = (holdFor: string | null | undefined, name: (id: string) => string) =>
  !holdFor || holdFor === "active"
    ? "Queued. It runs in the next profile the phone reports in front. Cancel it under Recent commands."
    : `Queued for ${name(holdFor)}. It runs when ${name(holdFor)} is the active profile. Cancel it under Recent commands.`;
