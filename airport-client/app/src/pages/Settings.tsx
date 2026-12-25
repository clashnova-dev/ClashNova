// pages/settings/index.vue: the groups behind a segmented control. Their drafts live in the stores,
// so switching groups keeps them.
import { Scroll, signal, View } from "nsh";
import { About } from "../components/settings/About.tsx";
import { General } from "../components/settings/General.tsx";
import { Network, NetworkSaveBar } from "../components/settings/Network.tsx";
import { Shortcuts } from "../components/settings/Shortcuts.tsx";
import { Updates } from "../components/settings/Updates.tsx";
import { t } from "../i18n.ts";
import { loadLogPath, refreshProxyDiagnostics } from "../stores/settings.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";

export function Settings() {
  const section = signal("general");
  void loadLogPath();
  void refreshProxyDiagnostics();
  return (
    <View class="min-h-0 flex-1">
      <View class="shrink-0 flex-row border-b border-line px-4 py-3">
        <SegmentedControl
          value={section()}
          label={t("nav.settings")}
          options={[
            { value: "general", label: t("settings.categoryGeneral") },
            { value: "network", label: t("nav.networkCheck") },
            { value: "shortcuts", label: t("settings.categoryShortcuts") },
            { value: "updates", label: t("settings.categoryUpdates") },
            { value: "about", label: t("settings.about") },
          ]}
          onChange={section.set}
        />
      </View>
      <If when={section() === "network"} else={<OtherGroups section={section()} />}>
        {/* The save bar follows the cards, and stays in view once they need scrolling. */}
        <Scroll class="min-h-0 shrink grow-0">
          <View class="p-4 pb-[22px]">
            <Network />
          </View>
        </Scroll>
        <View class="px-4">
          <NetworkSaveBar />
        </View>
      </If>
    </View>
  );
}

function OtherGroups(props: { section: string }) {
  return (
    <Scroll class="min-h-0 flex-1">
      <View class="p-4">
        <If when={props.section === "general"}>
          <General />
        </If>
        <If when={props.section === "shortcuts"}>
          <Shortcuts />
        </If>
        <If when={props.section === "updates"}>
          <Updates />
        </If>
        <If when={props.section === "about"}>
          <About />
        </If>
      </View>
    </Scroll>
  );
}
