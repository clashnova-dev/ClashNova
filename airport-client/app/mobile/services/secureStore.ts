// The Keychain items flutter_secure_storage keeps, read and written by the host app.
import { host } from "nsh";

export async function secureRead(key: string): Promise<string | null> {
  const value = await host.call("app.secureRead", { key });
  return typeof value === "string" ? value : null;
}

export async function secureWrite(key: string, value: string): Promise<void> {
  await host.call("app.secureWrite", { key, value });
}
