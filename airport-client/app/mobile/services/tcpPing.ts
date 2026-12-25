// The TCP handshake the latency test times while disconnected (`_tcpPing`). The host measures it:
// the interface has no raw sockets.
import { host } from "nsh";

/** Milliseconds to open a connection; -1 when it timed out, -2 when it failed. */
export function tcpPing(address: string, port: number, timeoutMs = 2500): Promise<number> {
  return host.call<number>("app.tcpPing", { host: address, port, timeoutMs }, { timeout: timeoutMs + 5000 });
}
