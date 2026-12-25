// Lightweight JSON syntax highlighting: turns JSON text into HTML with token spans for the editor's read-only highlight layer.
// No third-party dependency; unparseable fragments are escaped as plain text so the editor keeps working (highlighting degrades rather than fails).

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, ch => (ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : "&gt;"));
}

// Matches, in order: strings (including escapes), literal keywords, numbers. Other characters (punctuation, whitespace) are escaped as-is.
const TOKEN = /"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

export type JsonToken = { start: number; end: number; kind: "key" | "str" | "num" | "bool" | "null" };

/** The strings, literals and numbers of a JSON text, in order, by their place in it. */
export function jsonTokens(source: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  let match: RegExpExecArray | null;
  TOKEN.lastIndex = 0;
  while ((match = TOKEN.exec(source))) {
    const token = match[0];
    const end = match.index + token.length;
    let kind: JsonToken["kind"];
    if (token[0] === '"') {
      // A string immediately followed by a colon (whitespace allowed) is treated as an object key, colored differently from a plain string value.
      kind = /^\s*:/.test(source.slice(end, end + 64)) ? "key" : "str";
    } else if (token === "true" || token === "false") kind = "bool";
    else if (token === "null") kind = "null";
    else kind = "num";
    tokens.push({ start: match.index, end, kind });
  }
  return tokens;
}

/** JSON text → highlighted HTML. The caller is responsible for placing the result into a `white-space: pre` read-only layer. */
export function highlightJson(source: string): string {
  let html = "";
  let last = 0;
  for (const { start, end, kind } of jsonTokens(source)) {
    html += escapeHtml(source.slice(last, start));
    html += `<span class="tok-${kind}">${escapeHtml(source.slice(start, end))}</span>`;
    last = end;
  }
  html += escapeHtml(source.slice(last));
  return html;
}

/** Pretty-prints with two-space indentation when parseable, otherwise returns the input as-is (e.g. the user pasted YAML / a share link). */
export function prettyJson(source: string): string {
  try {
    return JSON.stringify(JSON.parse(source), null, 2);
  } catch {
    return source;
  }
}
