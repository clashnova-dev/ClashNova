// pages/lan: files and text between devices on the local network, as a paired conversation.
import { effect, lifecycle, signal, View, type ListRef } from "nsh";
import { AddDeviceDialog } from "../components/lan/AddDeviceDialog.tsx";
import { Conversation } from "../components/lan/Conversation.tsx";
import { DeviceRail, type Adding } from "../components/lan/DeviceRail.tsx";
import { IncomingRequestDialog } from "../components/lan/IncomingRequestDialog.tsx";
import { MyQrDialog } from "../components/lan/MyQrDialog.tsx";
import { PairedManageDialog } from "../components/lan/PairedManageDialog.tsx";
import { PairRequestDialog } from "../components/lan/PairRequestDialog.tsx";
import { SettingsDialog } from "../components/lan/SettingsDialog.tsx";
import { useLan } from "../hooks/useLan.ts";
import { t } from "../i18n.ts";

export function Lan() {
  let list: ListRef | undefined;
  // After the new rows are in the list.
  const lan = useLan(() => requestAnimationFrame(() => list?.scrollToEnd({ animated: false })));
  const drawer = signal(false);
  const open = signal<"" | "settings" | Exclude<Adding, "search">>("");
  const close = () => open.set("");
  // As in the original, leaving the window closes the add drawer.
  effect(() => {
    if (lifecycle() !== "active") drawer.set(false);
  });

  function add(way: Adding) {
    drawer.set(false);
    if (way === "search") return void lan.refresh();
    if (way === "paired") void lan.reloadTrusted();
    open.set(way);
  }
  function openSettings() {
    drawer.set(false);
    if (!lan.settings()) return;
    void lan.reloadTrusted();
    open.set("settings");
  }

  return (
    // Pulled out, so the device bar's text lines up with the page title.
    <View class="-ml-3 min-h-0 flex-1 flex-row overflow-hidden" accessibilityLabel={t("nav.lanTransfer")}>
      <DeviceRail lan={lan} drawer={drawer()} onDrawer={drawer.set} onAdd={add} onSettings={openSettings} />
      <View class="min-h-0 min-w-0 flex-1 bg-background" onMouseUp={() => drawer.set(false)}>
        <Conversation lan={lan} listRef={node => (list = node)} />
      </View>

      <If when={open() === "manual"}>
        <AddDeviceDialog onAdd={lan.addManual} onClose={close} />
      </If>
      <If when={open() === "qr"}>
        <MyQrDialog device={lan.localDevice()} onClose={close} />
      </If>
      <If when={open() === "settings" ? lan.settings() : null}>
        {settings => <SettingsDialog settings={settings()} onSave={lan.saveSettings} onClose={close} />}
      </If>
      <If when={open() === "paired"}>
        <PairedManageDialog
          trusted={lan.trusted()}
          onUnpair={fingerprint => void lan.unpair(fingerprint)}
          onClose={close}
        />
      </If>
      <If when={lan.pairRequest()}>
        {request => (
          <PairRequestDialog
            request={request()}
            responding={lan.responding()}
            onRespond={accept => void lan.respondPair(accept)}
          />
        )}
      </If>
      <If when={lan.incoming()}>
        {request => (
          <IncomingRequestDialog
            request={request()}
            responding={lan.responding()}
            onRespond={accept => void lan.respondIncoming(accept)}
          />
        )}
      </If>
    </View>
  );
}
