import { isScalar, parseDocument, visit } from "yaml";

// 有些订阅地址失效后仍以 HTTP 200 返回导航页，不能把网页里的链接当作节点。
export function rejectSubscriptionPage(raw: string) {
  if (/^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(raw)) throw new Error("error.subscriptionPage");
}

export function parseSubscriptionYaml(raw: string) {
  const doc = parseDocument(raw, { logLevel: "silent" });
  if (doc.errors.length) throw doc.errors[0];
  // short-id 是十六进制文本，不能让 YAML 丢掉前导零，或把 1e 开头的值解析成浮点数。
  visit(doc, {
    Pair(_, pair) {
      if (
        isScalar(pair.key) &&
        pair.key.value === "short-id" &&
        isScalar(pair.value) &&
        typeof pair.value.value === "number"
      ) {
        pair.value.value = pair.value.source;
      }
    },
  });
  return doc.toJS({ maxAliasCount: 50 });
}
