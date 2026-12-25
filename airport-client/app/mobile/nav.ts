// The pages of the app, pushed as the Flutter app pushes its MaterialPageRoutes.
import { createNavStack } from "nsh/base";

export type PageName =
  | "nodes"
  | "subscriptions"
  | "connections"
  | "logs"
  | "lan"
  | "settings"
  | "network"
  | "about"
  | "help"
  | "chain"
  | "ruleSets"
  | "ruleSetForm"
  | "perApp"
  | "update";
/** A rule-set file the user picked, for the form to save. */
export interface RuleFile {
  name: string;
  bytes: Uint8Array;
}

export type Route =
  | { name: "home" }
  | { name: Exclude<PageName, "ruleSetForm"> }
  | { name: "ruleSetForm"; file?: RuleFile }
  | { name: "lanChat"; fingerprint: string };

export const nav = createNavStack<Route>([{ name: "home" }]);

export function open(name: Exclude<PageName, "ruleSetForm">) {
  nav.push({ name });
}
