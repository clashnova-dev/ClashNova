// 浏览器预览 Mock 的独立状态管理。
//
// 这里集中管理「模拟连接相位 / 模拟网络设置 / 模拟日志」，与各领域 mock 实现解耦；
// 日志采用有界缓存，禁止无限增长。Mock 的状态完全独立于真实传输层。

import { DEFAULT_PROXY_PORT, defaultTunSettings, type NetworkSettings } from "../../lib/network-settings";
import type { Phase } from "../../lib/connection";
import type { AppPolicy } from "../../lib/app-policies";
import type { Snapshot } from "../generated/bindings";
import type { CommandName, CommandArgs, CommandResult } from "../contracts/commands";

/** 单个命令的 Mock 处理器：入参/返回类型由 CommandMap 约束，强类型且无 any。 */
export type MockHandler<C extends CommandName> = (args: CommandArgs<C>) => Promise<CommandResult<C>> | CommandResult<C>;

/** 命令 → Mock 处理器 的（部分）映射；每个领域 mock 只填自己负责的命令。 */
export type MockHandlers = { [C in CommandName]?: MockHandler<C> };

/** Mock 工厂所需的宿主依赖：读取应用策略、生成带时间戳的日志行。 */
export interface MockDeps {
  appPolicies(): Record<string, AppPolicy>;
  logLine(value: string): string;
}

/** 有界日志缓存：超出上限时丢弃最旧的行，保证内存占用恒定。 */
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

/** 可变的 Mock 运行状态。 */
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

/** 由当前 Mock 状态生成一个连接快照。 */
export function mockSnapshot(state: MockState): Snapshot {
  return { phase: state.phase, message: state.note, logs: state.logs.snapshot() };
}
