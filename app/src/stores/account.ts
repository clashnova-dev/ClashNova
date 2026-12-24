// The account server the build was given. Signing in comes with the account page; until then
// requests go without a session, as in the original's builds that have no login.
import { signal } from "nsh";
import { createAuthenticatedApi } from "../../../src/lib/authenticated-api.ts";
import { system } from "../native.ts";

export const server = signal("");

export async function loadServer() {
  server.set(await system.serverAddress());
}

export const api = createAuthenticatedApi({
  baseUrl: () => server(),
  session: () => ({ accessToken: "", refreshToken: "", revision: 0 }),
  replaceSession: () => {},
  persistSession: async () => {},
});
