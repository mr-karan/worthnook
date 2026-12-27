import { api } from "./api";

const PATH = "/api/v1/auth/push";

const installed = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
const isApple = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

/** iPhones and iPads only allow notifications for an app on the Home Screen. */
export function pushSupport(): "yes" | "install" | "no" {
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return "yes";
  return window.isSecureContext && isApple() && !installed() ? "install" : "no";
}

const registration = () => navigator.serviceWorker.getRegistration("/app/");
const subscription = async () => (await registration())?.pushManager.getSubscription();

/** Makes the browser and the server agree on where to send. Turning on, and signing in again, both do this. */
async function connect() {
  const { publicKey, endpoint } = await api.get<{ publicKey: string; endpoint: string | null }>(PATH);
  const { pushManager } = await navigator.serviceWorker.ready;
  const key = Uint8Array.from(atob(publicKey.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
  let current = await pushManager.getSubscription();
  const theirs = current?.options.applicationServerKey;
  // The server has a new key, for example after moving to another machine.
  if (current && theirs && String(new Uint8Array(theirs)) !== String(key)) {
    await current.unsubscribe();
    current = null;
  }
  current ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  if (current.endpoint === endpoint) return;
  const { keys } = current.toJSON();
  await api.put(PATH, { endpoint: current.endpoint, p256dh: keys?.p256dh, auth: keys?.auth });
}

export const pushIsOn = async () => Notification.permission === "granted" && !!await subscription();

/** Resolves to what went wrong with the test, if anything did. */
export async function turnPushOn(): Promise<string | null> {
  // Safari only asks straight after a tap, so this comes before any request.
  if (await Notification.requestPermission() !== "granted") {
    throw new Error("Notifications are blocked. Allow them for Worthnook in this device’s settings, then try again.");
  }
  await connect();
  return (await api.post<{ error: string | null }>(PATH + "/test")).error;
}

export async function turnPushOff() {
  await api.del(PATH);
  await (await subscription())?.unsubscribe();
  await navigator.clearAppBadge?.();
}

/** Signing out ends notifications on the server. Signing in again on the same device brings them back. */
export async function resumePush(): Promise<boolean> {
  if (pushSupport() !== "yes" || !await pushIsOn()) return false;
  await connect();
  return true;
}
