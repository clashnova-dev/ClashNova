export type RepairKey = "connection" | "systemProxy" | "dns";
export type RepairStatus =
  "checking" | "ok" | "problem" | "pending" | "fixing" | "fixed" | "failed" | "unresolved" | "off" | "unknown";
export const REPAIR_KEYS: RepairKey[] = ["connection", "systemProxy", "dns"];
export type RepairActionResult = { key: RepairKey; error?: string };
export type RepairReport = RepairActionResult[];
export type RepairProgress = (key: RepairKey) => void;
export type RepairObservation = {
  connected: boolean;
  mode: string;
  dnsOk: boolean;
  repair?: {
    connection: "ok" | "problem" | "off";
    systemProxy: "ok" | "problem" | "off" | "unknown";
    systemProxyError?: string | null;
  };
};
