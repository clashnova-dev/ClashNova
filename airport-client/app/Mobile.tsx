import { colorScheme, effect, host, mount, platform } from "nsh";
import { NavStack } from "nsh/base";
import { nav, type Route } from "./mobile/nav.ts";
import { HomePage } from "./mobile/pages/Home.tsx";
import { AboutPage } from "./mobile/pages/About.tsx";
import { AppUpdatePage } from "./mobile/pages/AppUpdate.tsx";
import { ChainPage } from "./mobile/pages/Chain.tsx";
import { ConnectionsPage } from "./mobile/pages/Connections.tsx";
import { HelpPage } from "./mobile/pages/Help.tsx";
import { LanPage } from "./mobile/pages/Lan.tsx";
import { LanChatPage } from "./mobile/pages/LanChat.tsx";
import { LanDialogs } from "./mobile/pages/LanDialogs.tsx";
import { LogsPage } from "./mobile/pages/Logs.tsx";
import { NetworkPage } from "./mobile/pages/Network.tsx";
import { NodesPage } from "./mobile/pages/Nodes.tsx";
import { PerAppPage } from "./mobile/pages/PerApp.tsx";
import { RuleSetFormPage } from "./mobile/pages/RuleSetForm.tsx";
import { RuleSetsPage } from "./mobile/pages/RuleSets.tsx";
import { SettingsPage } from "./mobile/pages/Settings.tsx";
import { SubscriptionsPage } from "./mobile/pages/Subscriptions.tsx";
import { restore } from "./mobile/stores/app.ts";
import { restoreAppUpdate } from "./mobile/stores/appUpdate.ts";
import { restorePerApp } from "./mobile/stores/perApp.ts";
import { refreshDueRuleSets, restoreRuleSets } from "./mobile/stores/ruleSets.ts";
import { restoreSettings } from "./mobile/stores/settings.ts";
import { restoreSubscriptions } from "./mobile/stores/subscriptions.ts";
import { startCore } from "./mobile/stores/tunnel.ts";

// `AppState.init`: what was stored, then the core, then the rule sets that are due.
void Promise.all([restore(), restoreSettings(), restorePerApp(), restoreSubscriptions(), restoreRuleSets()])
  .then(startCore)
  .then(refreshDueRuleSets);
void restoreAppUpdate();

function screen(route: Route) {
  switch (route.name) {
    case "home":
      return <HomePage />;
    case "subscriptions":
      return <SubscriptionsPage />;
    case "nodes":
      return <NodesPage />;
    case "chain":
      return <ChainPage />;
    case "connections":
      return <ConnectionsPage />;
    case "logs":
      return <LogsPage />;
    case "help":
      return <HelpPage />;
    case "settings":
      return <SettingsPage />;
    case "network":
      return <NetworkPage />;
    case "about":
      return <AboutPage />;
    case "perApp":
      return <PerAppPage />;
    case "update":
      return <AppUpdatePage />;
    case "lan":
      return <LanPage />;
    case "lanChat":
      return <LanChatPage fingerprint={route.fingerprint} />;
    case "ruleSets":
      return <RuleSetsPage />;
    case "ruleSetForm":
      return <RuleSetFormPage route={route} />;
  }
}

mount(() => {
  // Android's host sets the status and navigation bar icons; it has to be told the scheme.
  if (platform.os === "android") {
    effect(() => void host.call("app.systemBars", { dark: colorScheme() === "dark" }));
  }
  return (
    <>
      <NavStack state={nav} style={{ flex: 1 }}>
        {screen}
      </NavStack>
      <LanDialogs />
    </>
  );
});
