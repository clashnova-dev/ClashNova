// The one place the IPC data contracts (the DTOs) are gathered.
//
// This project does not generate bindings with tauri-specta (a team decision), so these are
// declared here by hand, one per serde DTO on the Rust side. Every IPC data structure the frontend
// refers to comes through this file; writing an equivalent IPC type again inside business code is
// not allowed. Should tauri-specta ever be adopted, its output replaces this file.
//
// By convention: when a Tauri command's arguments or return shape change, register the TS type
// here first, then map command to (arguments, return) in contracts/commands.ts, which is what
// keeps the two sides' contract in step.

import type { Phase } from "../../lib/connection";
import type { NetworkSettings, TunSettings } from "../../lib/network-settings";
import type { AppPolicy } from "../../lib/app-policies";
import type { PortConflict } from "../../lib/port-conflict";
import type { SubscriptionDownload } from "../../lib/subscription-info";
import type { SpeedSample, ProbeDelay } from "../../types/probe";
import type {
  LanLocalDevice,
  LanDiscoveredDevice,
  LanTransferTask,
  LanHistoryEntry,
  LanSettings,
  LanIncomingRequest,
  LanProgress,
  LanTrustedDevice,
  LanPairRequest,
} from "../../lib/lan-transfer";

// Re-export each domain's DTOs, so inside the bridge this file is the only source depended on.
export type {
  Phase,
  NetworkSettings,
  TunSettings,
  AppPolicy,
  PortConflict,
  SubscriptionDownload,
  SpeedSample,
  ProbeDelay,
};
export type {
  LanLocalDevice,
  LanDiscoveredDevice,
  LanTransferTask,
  LanHistoryEntry,
  LanSettings,
  LanIncomingRequest,
  LanProgress,
  LanTrustedDevice,
  LanPairRequest,
};

/** The connection mode: system proxy, virtual interface (TUN) or manual proxy. This is Rust's
 * connection-mode argument. */
export type ConnectionMode = "system" | "tun" | "manual";

/** A snapshot of the core's connection state, as returned by connection_state, connect and
 * disconnect. */
export type Snapshot = {
  mode?: ConnectionMode;
  phase: Phase;
  message: string;
  logs?: string[];
  blocked?: boolean;
  guarded?: boolean;
};

/** The outcome of setting a per-app network policy. */
export type ApplicationPolicyResult = {
  policies: Record<string, AppPolicy>;
  applied: boolean;
  closed: number;
};

/** The payload of a speed-test progress event, shared by download and upload. */
export type SpeedProgress = {
  mbps: number;
  bytes: number;
};

/** The payload of a connection progress event. */
export type ConnectionProgress = {
  stage: string;
};
