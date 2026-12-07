// State management for the browser-preview Mock, on its own.
//
// The simulated connection phase, the simulated network settings and the simulated logs all live
// here, apart from each domain's mock implementation. The log buffer is bounded and must never
// grow without limit. The Mock's state is entirely independent of the real transport layer.

import { DEFAULT_PROXY_PORT, defaultTunSettings, type NetworkSettings } from "../../lib/network-settings";
import type { Phase } from "../../lib/connection";
import type { AppPolicy } from "../../lib/app-policies";
import type { Snapshot } from "../generated/bindings";
import type { CommandName, CommandArgs, CommandResult } from "../contracts/commands";

/** One command's Mock handler. CommandMap constrains the argument and return types, so this is
 * fully typed with no any. */
export type MockHandler<C extends CommandName> = (args: CommandArgs<C>) => Promise<CommandResult<C>> | CommandResult<C>;

/** A partial map of command to Mock handler: each domain's mock fills in only its own commands. */
export type MockHandlers = { [C in CommandName]?: MockHandler<C> };

/** What the Mock factory needs from the host: reading the app policies, and producing a log line
 * with a timestamp. */
export interface MockDeps {
  appPolicies(): Record<string, AppPolicy>;
  logLine(value: string): string;
}

/** A bounded log buffer: past the limit the oldest line goes, which keeps memory use constant. */
export class BoundedLog {
  private lines: string[] = [];
  constructor(private readonly limit = 500) {}

  push(line: string): void {
    this.lines.push(line);
    if (this.lines.length > this.limit) this.lines.splice(0, this.lines.length - this.limit);
  }

  clear(): void {
    this.lines = [];
  }

  snapshot(): string[] {
    return [...this.lines];
  }
}

/** The Mock's mutable runtime state. */
export interface MockState {
  phase: Phase;
  note: string;
  network: NetworkSettings;
  readonly logs: BoundedLog;
}

export function createMockState(): MockState {
  return {
    phase: "IDLE",
    note: "preview.noCore",
    network: { proxyPort: DEFAULT_PROXY_PORT, allowLan: false, tun: defaultTunSettings() },
    logs: new BoundedLog(),
  };
}

/** Builds a connection snapshot from the Mock's current state. */
export function mockSnapshot(state: MockState): Snapshot {
  return { phase: state.phase, message: state.note, logs: state.logs.snapshot() };
}
