// 统一错误协议。
//
// 设计原则：
// 1. 由 bridge 本层「主动产生」的错误（能力不支持、命令未登记等）一律使用 BridgeError，
//    携带稳定的错误码 code 与国际化键 i18nKey，供调用方做「按 code 判断」而非「匹配字符串」。
// 2. 来自 Tauri invoke 的后端错误「原样透传」，不额外包装，以保持 error.message / String(error)
//    的既有文案与行为不变（后端错误本身已是最终文案或 i18n 键）。
// 禁止通过 error.message 的字符串匹配来做业务分支判断。

/** 错误码：用于按语义分支，稳定且与文案解耦。 */
export const BridgeErrorCode = {
  /** 当前传输层（如浏览器预览）不支持该能力。 */
  Unsupported: "UNSUPPORTED",
  /** 命令未在契约中登记（通常是开发期遗漏）。 */
  CommandNotFound: "COMMAND_NOT_FOUND",
  /** 传输通道本身失败。 */
  Transport: "TRANSPORT",
} as const;
export type BridgeErrorCode = (typeof BridgeErrorCode)[keyof typeof BridgeErrorCode];

export interface BridgeErrorOptions {
  /** 国际化键；作为 message，使 UI 经 i18n 渲染时与普通错误一致。 */
  i18nKey?: string;
  cause?: unknown;
}

/** bridge 层统一错误类型。message 使用 i18nKey 原文，保证读取 message 字段即可直接交给 i18n 渲染。 */
export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly i18nKey?: string;

  constructor(code: BridgeErrorCode, message: string, options: BridgeErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "BridgeError";
    this.code = code;
    this.i18nKey = options.i18nKey ?? message;
  }
}

export function isBridgeError(value: unknown): value is BridgeError {
  return value instanceof BridgeError;
}

/** 构造「能力不支持」错误：message 直接用 i18n 键，供预览/降级场景明确告知调用方。 */
export function unsupported(i18nKey: string): BridgeError {
  return new BridgeError(BridgeErrorCode.Unsupported, i18nKey, { i18nKey });
}
