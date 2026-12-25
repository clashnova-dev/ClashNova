// The network preferences lib/app_state.dart keeps, under the same keys.
import { signal, Storage } from "nsh";
import { applyRecover, reconnect } from "./tunnel.ts";

export const tunStacks = ["sing-tun", "mixed", "system", "gvisor"] as const;
export type TunStack = (typeof tunStacks)[number];
export const tunStackLabels: Record<TunStack, string> = {
  "sing-tun": "sing-tun",
  mixed: "Mixed",
  system: "System",
  gvisor: "gVisor",
};

export const minTunMtu = 1280;
export const maxTunMtu = 9000;

export const tunStack = signal<TunStack>("sing-tun");
export const tunMtu = signal(1500);
export const tunIpv6 = signal(false);
export const dnsHijack = signal(true);
export const recoverNetwork = signal(true);
export const bypassLan = signal(true);

export function parseTunMtu(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  const mtu = Number(trimmed);
  return mtu < minTunMtu || mtu > maxTunMtu ? null : mtu;
}

/** A running tunnel takes each change by reconnecting, except recovery, which the system applies. */
export async function setTunStack(value: TunStack) {
  if (value === tunStack()) return;
  tunStack.set(value);
  await Storage.setItem("tunStack", value);
  await reconnect();
}

export async function setTunMtu(value: number) {
  if (value === tunMtu()) return;
  tunMtu.set(value);
  await Storage.setItem("tunMtu", String(value));
  await reconnect();
}

const switches = { tunIpv6, dnsHijack, recoverNetwork, bypassLan };
export type NetworkSwitch = keyof typeof switches;

export async function setSwitch(key: NetworkSwitch, value: boolean) {
  if (value === switches[key]()) return;
  switches[key].set(value);
  await Storage.setItem(key, String(value));
  if (key === "recoverNetwork") await applyRecover(value);
  else await reconnect();
}

export async function restoreSettings() {
  const stack = await Storage.getItem("tunStack");
  if (tunStacks.includes(stack as TunStack)) tunStack.set(stack as TunStack);
  const mtu = parseTunMtu((await Storage.getItem("tunMtu")) ?? "");
  if (mtu !== null) tunMtu.set(mtu);
  for (const key of Object.keys(switches) as NetworkSwitch[]) {
    const saved = await Storage.getItem(key);
    if (saved !== null) switches[key].set(saved === "true");
  }
}
