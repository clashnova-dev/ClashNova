// layout/index.vue: the sidebar beside a column of header and page.
import { Scroll, Text, View } from "nsh";
import { ConfirmationDialog } from "./components/ConfirmationDialog.tsx";
import { ImportLinkDialog } from "./components/ImportLinkDialog.tsx";
import { Toast } from "./components/Toast.tsx";
import { Header } from "./layout/Header.tsx";
import { Sidebar } from "./layout/Sidebar.tsx";
import { t } from "./i18n.ts";
import { Connections } from "./pages/Connections.tsx";
import { Help } from "./pages/Help.tsx";
import { Lan } from "./pages/Lan.tsx";
import { Logs } from "./pages/Logs.tsx";
import { NetworkCheck } from "./pages/NetworkCheck.tsx";
import { Nodes } from "./pages/Nodes.tsx";
import { NotMigrated } from "./pages/NotMigrated.tsx";
import { Overview } from "./pages/Overview.tsx";
import { Settings } from "./pages/Settings.tsx";
import { Subscriptions } from "./pages/Subscriptions.tsx";
import { releaseGuard } from "./stores/connection.ts";
import { busy, guardBlocking } from "./stores/core.ts";
import { keepPageScroll, tab } from "./stores/navigation.ts";
import { Button } from "./ui/Button.tsx";

function ScrollingPage() {
  return (
    <Scroll class="flex-1" ref={keepPageScroll}>
      {/* At least the viewport's height, so the overview's last strip can sit at the bottom. */}
      <View class="min-h-full px-6 pb-6 pt-2 max-[961px]:px-4 max-[961px]:pb-4">
        <If when={tab() === "home"} else={<OtherPage />}>
          <Overview />
        </If>
      </View>
    </Scroll>
  );
}

function OtherPage() {
  return (
    <If when={tab() === "sub"} else={<NetworkOrHelp />}>
      <Subscriptions />
    </If>
  );
}

function NetworkOrHelp() {
  return (
    <If when={tab() === "network"} else={<HelpOrNot />}>
      <NetworkCheck />
    </If>
  );
}

function HelpOrNot() {
  return (
    <If when={tab() === "help"} else={<NotMigrated />}>
      <Help />
    </If>
  );
}

/** Pages whose list scrolls instead of the page, so their toolbar stays put. */
const fixedPages = new Set(["nodes", "logs", "connections", "settings", "lan"]);
const fixedPage = () => fixedPages.has(tab());

function FixedPage() {
  return (
    <View class="min-h-0 flex-1 px-6 pb-6 pt-2 max-[961px]:px-4 max-[961px]:pb-4">
      <If when={tab() === "nodes"} else={<OtherFixedPage />}>
        <Nodes />
      </If>
    </View>
  );
}

function OtherFixedPage() {
  return (
    <If when={tab() === "logs"} else={<ConnectionsOrSettings />}>
      <Logs />
    </If>
  );
}

function ConnectionsOrSettings() {
  return (
    <If when={tab() === "settings"} else={<ConnectionsOrLan />}>
      <Settings />
    </If>
  );
}

function ConnectionsOrLan() {
  return (
    <If when={tab() === "lan"} else={<Connections />}>
      <Lan />
    </If>
  );
}

/** The kill switch holding the network back, with the way out. */
function GuardBanner() {
  return (
    <View
      role="alert"
      class="mx-6 mt-3.5 flex-row items-center gap-3 rounded-field border border-danger-border bg-danger-bg px-3.5 py-[11px]"
    >
      <Text class="min-w-0 flex-1 text-body text-danger">{t("tun.guardBlocking")}</Text>
      <Button disabled={busy()} label={t("tun.guardRelease")} onPress={() => void releaseGuard()} />
    </View>
  );
}

export function Shell() {
  return (
    <View class="flex-1 flex-row overflow-hidden bg-background text-foreground">
      <Sidebar />
      <View class="min-w-0 flex-1 flex-col">
        <Header />
        <If when={guardBlocking()}>
          <GuardBanner />
        </If>
        <If when={fixedPage()} else={<ScrollingPage />}>
          <FixedPage />
        </If>
      </View>
      <Toast />
      <ImportLinkDialog />
      <ConfirmationDialog />
    </View>
  );
}
