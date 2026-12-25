// Subscription downloads, with the rules of lib/core/mobile_http.dart: one deadline, a bounded body
// and an explicit redirect policy.
import { host } from "nsh";
import { AppError } from "../errors.ts";

const maxBytes = 2 * 1024 * 1024;
const timeout = 20_000;

/** `MobileHttp.validateUri`. Plain HTTP reaches this machine only, and only in a debug build of the
 * host app; `developmentHttp: false` refuses it there too. */
export function validateUri(value: string, developmentHttp = true): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("msg.httpsRequired");
  }
  const local = ["localhost", "127.0.0.1", "[::1]", "10.0.2.2"].includes(url.hostname);
  if (
    !/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ||
    !url.hostname ||
    url.username ||
    url.password ||
    value.includes("#") ||
    value.length > 8192 ||
    /[\x00-\x20\x7f]/.test(value) ||
    !(url.protocol === "https:" || (developmentHttp && host.params.debug === true && url.protocol === "http:" && local))
  ) {
    throw new AppError("msg.httpsRequired");
  }
  return url;
}

/** `httpsUrl` of lib/core/app_update.dart: null for anything but a clean HTTPS address. */
export function httpsUrl(raw: string): URL | null {
  if (!raw) return null;
  try {
    return validateUri(raw.trim(), false);
  } catch {
    return null;
  }
}

function redirectAllowed(initial: URL, next: URL): boolean {
  return initial.protocol === "https:" ? next.protocol === "https:" : initial.origin === next.origin;
}

async function readText(response: Response): Promise<string> {
  return new TextDecoder().decode(await readBytes(response, maxBytes, "msg.subscriptionTooLarge"));
}

async function readBytes(response: Response, limit: number, tooLarge: string, onChunk?: () => void): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk?.();
    size += value.length;
    if (size > limit) {
      void reader.cancel();
      throw new AppError(tooLarge);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

async function follow(initial: URL, headers: Record<string, string>, signal: AbortSignal) {
  let current = initial;
  // Header names are matched without case, so a provider's own user agent replaces ours.
  let sent: Record<string, string> = { "user-agent": "clash.meta" };
  for (const [name, value] of Object.entries(headers)) sent[name.toLowerCase()] = value;
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(current.href, {
      headers: sent,
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal,
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (redirects >= 3 || !location) throw new AppError("msg.redirectRejected");
      const next = validateUri(new URL(location, current).href);
      if (!redirectAllowed(initial, next)) throw new AppError("msg.redirectRejected");
      // A provider's credentials go to its own site only.
      if (next.origin !== current.origin) {
        sent = Object.fromEntries(
          Object.entries(sent).filter(([name]) => ["user-agent", "accept", "accept-encoding"].includes(name))
        );
      }
      void response.body?.cancel();
      current = next;
      continue;
    }
    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
      throw new AppError("msg.subscriptionTooLarge");
    }
    return { status: response.status, body: await readText(response) };
  }
}

/** A subscription or provider GET: `MobileHttp.request` with `subscription: true`. */
export async function download(
  address: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: string }> {
  const initial = validateUri(address);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AppError("msg.networkFailed"));
    }, timeout);
  });
  try {
    return await Promise.race([follow(initial, headers, controller.signal), deadline]);
  } catch (error) {
    // Network errors name the address, which may hold the subscription's token.
    throw error instanceof AppError ? error : new AppError("msg.networkFailed");
  } finally {
    clearTimeout(timer);
  }
}

/** `UpdateService.fetchBytes`, which rule sets and the update check download with: HTTPS only, at
 * most `limit` bytes, and 30 seconds without an answer or a chunk ends it. */
export async function downloadFile(url: URL, limit: number, headers: Record<string, string> = {}): Promise<Uint8Array> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expire = () => {};
  const deadline = new Promise<never>((_, reject) => {
    expire = () => {
      controller.abort();
      reject(new Error("timeout"));
    };
  });
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(expire, 30_000);
  };
  const read = async () => {
    let current = url;
    for (let redirects = 0; ; redirects++) {
      wait();
      const response = await fetch(current.href, {
        headers: { "user-agent": "ClashNova-Mobile", ...headers },
        redirect: "manual",
        credentials: "omit",
        cache: "no-store",
        signal: controller.signal,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (redirects >= 3 || !location) throw new AppError("msg.redirectRejected");
        void response.body?.cancel();
        current = validateUri(new URL(location, current).href, false);
        continue;
      }
      if (response.status !== 200) throw new AppError("settings.updateFailed", { error: String(response.status) });
      return readBytes(response, limit, "settings.rulesTooLarge", wait);
    }
  };
  try {
    return await Promise.race([read(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
