// The Flutter app's own parsing, compiled to core.gen.js (see core/entry.dart).
import "./core.gen.js";
import { AppError } from "../errors.ts";

/** A sing-box outbound. */
export interface Outbound {
  tag: string;
  type: string;
  server?: string;
  server_port?: number;
  [field: string]: unknown;
}

/** A sing-box config, kept as the core made it. */
export type Profile = Record<string, unknown>;

export interface LoadedProfile {
  profile: Profile;
  nodes: Outbound[];
  /** Name and reason of each node the core left out. */
  skipped: [string, string][];
}

type Failure = { error: { key?: string; params?: Record<string, string> | null; message?: string } };

interface CoreApi {
  loadProfile(content: string, fetch: (url: string, headers: string) => Promise<string>): Promise<string>;
  profileNodes(profile: string): string;
  canEditTls(node: string): boolean;
  effectiveProfile(profile: string, overrides: string): string;
  suggestTag(name: string): string;
  ruleSets(stored: string): string;
  dueRuleSets(stored: string): string;
  stageRuleSet(request: string, bytes: Uint8Array): string;
  checkProfile(profile: string, overrides: string, stored: boolean, check: ConfigCheck): Promise<string>;
  validateProfile(profile: string, check: ConfigCheck): Promise<string>;
  buildConnection(request: string): string;
  releaseSums(release: string, current: string, downloadBase: string): string;
  updateOffer(release: string, sums: string, current: string, abis: string, downloadBase: string): string;
  commitConnection(): void;
  clearConnection(): void;
  selectOutbound(tag: string): string;
  qrModules(data: string): string;
  lanQrUri(ip: string, port: number, fingerprint: string, alias: string): string;
  parseLanQr(raw: string): string;
}

const core = () => (globalThis as unknown as { clashNovaCore: CoreApi }).clashNovaCore;

/** `SubscriptionParser.loadProfile`; `fetch` downloads the providers the content names. */
export async function loadProfile(
  content: string,
  fetch: (url: string, headers: Record<string, string>) => Promise<string>
): Promise<LoadedProfile> {
  // A download's own error keeps its message key; the core would only see its text.
  let failed: unknown;
  const answer = JSON.parse(
    await core().loadProfile(content, async (url, headers) => {
      try {
        return await fetch(url, JSON.parse(headers) as Record<string, string>);
      } catch (error) {
        failed = error;
        throw error;
      }
    })
  ) as LoadedProfile | Failure;
  if ("error" in answer) {
    if (failed !== undefined) throw failed;
    throw failure(answer);
  }
  return answer;
}

function failure({ error }: Failure): Error {
  return error.key ? new AppError(error.key, error.params ?? undefined) : new Error(error.message);
}

/** TLS settings of one node, by field (`TlsOptions` of lib/core/node_tls.dart). */
export type TlsOptions = Record<string, string>;

/** Whether the node's TLS settings can be edited. */
export function canEditTls(node: Outbound): boolean {
  return core().canEditTls(JSON.stringify(node));
}

/** `ExternalSub.effectiveProfile`: throws for a combination the kernel cannot run. */
export function effectiveProfile(profile: Profile, overrides: Record<string, TlsOptions>): Profile {
  const answer = JSON.parse(core().effectiveProfile(JSON.stringify(profile), JSON.stringify(overrides))) as
    | { profile: Profile }
    | Failure;
  if ("error" in answer) throw failure(answer);
  return answer.profile;
}

export function profileNodes(profile: Profile): Outbound[] {
  return JSON.parse(core().profileNodes(JSON.stringify(profile))) as Outbound[];
}

/** `LocalRuleSet`: a rule set of the user's, stored in a directory the core reads. */
export interface RuleSet {
  id: string;
  name: string;
  tag: string;
  enabled: boolean;
  /** `id.srs` or `id.json` inside the rule-set directory. */
  fileName: string;
  format: "binary" | "source";
  source: string;
  remote: boolean;
  size: number;
  digest: string;
  updatedAt: string;
  intervalHours: number;
  viaProxy: boolean;
  action: "proxy" | "direct" | "reject";
}

/** What `storeRuleSetFile` is given, beside the file's bytes. */
export interface NewRuleSet {
  /** The rule-set directory. */
  root: string;
  /** The stored rule sets, as JSON. */
  existing: string;
  name: string;
  tag: string;
  fileLabel: string;
  source: string;
  remote: boolean;
  intervalHours: number;
  viaProxy: boolean;
  action: RuleSet["action"];
  /** The rule set these bytes update. */
  replaceId?: string;
}

/** `suggestTag`: a tag made from a file name. */
export function suggestTag(name: string): string {
  return core().suggestTag(name);
}

/** `parseLocalRuleSets`; throws for anything stored that is not a rule-set list. */
export function parseRuleSets(stored: string): RuleSet[] {
  return answer<{ sets: RuleSet[] }>(core().ruleSets(stored)).sets;
}

export function dueRuleSets(stored: string): string[] {
  return answer<{ ids: string[] }>(core().dueRuleSets(stored)).ids;
}

/** `storeRuleSetFile`: the rule set under its temporary file name, and the config the core has to
 * accept before it takes the previous file's place. */
export function stageRuleSet(request: NewRuleSet, bytes: Uint8Array): { set: RuleSet; config: string } {
  return answer<{ set: RuleSet; config: string }>(core().stageRuleSet(JSON.stringify(request), bytes));
}

/** Has libbox check a config: null, or its words for one it cannot run. */
export type ConfigCheck = (config: string) => Promise<string | null | undefined>;

/** A core call that asks `check` about configs. A check that fails to run is thrown as it was: the
 * core would only see its text. */
async function checking<T>(check: ConfigCheck, call: (check: ConfigCheck) => Promise<string>): Promise<T> {
  let failed: unknown;
  const json = await call(async config => {
    try {
      return (await check(config)) ?? null;
    } catch (error) {
      failed = error;
      throw error;
    }
  });
  const value = JSON.parse(json) as T | Failure;
  if ((value as Failure).error) {
    if (failed !== undefined) throw failed;
    throw failure(value as Failure);
  }
  return value as T;
}

/** `_checkSubscription`: the profile without the nodes libbox refuses. A `stored` one is filtered
 * again first. */
export function checkProfile(
  profile: Profile,
  overrides: Record<string, TlsOptions>,
  stored: boolean,
  check: ConfigCheck
): Promise<LoadedProfile> {
  return checking(check, ask =>
    core().checkProfile(JSON.stringify(profile), JSON.stringify(overrides), stored, ask)
  );
}

/** `SingBoxCore.validateProfile`: throws for a profile libbox cannot run. */
export async function validateProfile(profile: Profile, check: ConfigCheck): Promise<void> {
  await checking(check, ask => core().validateProfile(JSON.stringify(profile), ask));
}

/** What a connection is built from (`AppState._startConnect`). */
export interface ConnectionRequest {
  /** The subscription's profile with its TLS overrides applied. */
  profile: Profile;
  /** The chain's node tags, entry to exit. */
  chain: string[];
  /** The selected node's tag; null is automatic. */
  selected: string | null;
  stack: string;
  mtu: number;
  ipv6: boolean;
  dnsHijack: boolean;
  bypassLan: boolean;
  /** Android's per-app list and public Wi-Fi preset. */
  perApp: {
    mode: "bypass" | "include";
    packages: string[];
    publicWifi: boolean;
    defaultBrowser: string | null;
    portalApps: string[];
  };
  /** The stored rule sets, as JSON, their directory and the files in it. */
  ruleSets: string;
  ruleRoot: string;
  ruleFiles: string[];
}

/** The sing-box config to run. */
export function buildConnection(request: ConnectionRequest): string {
  return answer<{ config: string }>(core().buildConnection(JSON.stringify(request))).config;
}

/** The config last built is the one running now. */
export function commitConnection() {
  core().commitConnection();
}

export function clearConnection() {
  core().clearConnection();
}

/** `SingBoxCore.select`: each selector and the member it has to pick to route through `tag`. */
export function selectOutbound(tag: string): [string, string][] {
  return answer<{ changes: [string, string][] }>(core().selectOutbound(tag)).changes;
}

function answer<T>(json: string): T {
  const value = JSON.parse(json) as T | Failure;
  if ((value as Failure).error) throw failure(value as Failure);
  return value as T;
}

/** An APK to offer (`UpdateOffer` of lib/core/app_update.dart). */
export interface UpdateOffer {
  version: string;
  url: string;
  sha256: string;
}

/** The checksum file of a release newer than `current`, or null when there is nothing newer. */
export function releaseSums(release: string, current: string, downloadBase: string): string | null {
  return answer<{ sumsUrl?: string }>(core().releaseSums(release, current, downloadBase)).sumsUrl ?? null;
}

/** The APK of that release for one of `abis`, checked against its checksum file. */
export function updateOffer(
  release: string,
  sums: string,
  current: string,
  abis: string[],
  downloadBase: string
): UpdateOffer | null {
  const json = core().updateOffer(release, sums, current, JSON.stringify(abis), downloadBase);
  return answer<{ offer?: UpdateOffer }>(json).offer ?? null;
}

/** The modules of the QR code the Flutter app shows for `data`, a string of 0 and 1 per row. */
export function qrModules(data: string): string[] {
  return JSON.parse(core().qrModules(data)) as string[];
}

export interface LanQrCode {
  ip: string;
  port: number;
  fingerprint: string;
  alias: string;
}

/** `LanQrPayload.toUri`. */
export function lanQrUri(code: LanQrCode): string {
  return core().lanQrUri(code.ip, code.port, code.fingerprint, code.alias);
}

/** `LanQrPayload.parse`: null for a code that is not a device's. */
export function parseLanQr(raw: string): LanQrCode | null {
  return JSON.parse(core().parseLanQr(raw)) as LanQrCode | null;
}
