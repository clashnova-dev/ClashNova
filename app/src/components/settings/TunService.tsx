// The privileged network service TUN mode needs, with install, repair and removal
// (components/settings/TunServiceSettings.vue).
import { signal, Text, View } from "nsh";
import { t, tx } from "../../i18n.ts";
import { confirm } from "../../stores/confirmation.ts";
import { notify } from "../../stores/notice.ts";
import { installTunService, refreshTunService, tunBusy, tunStatus, uninstallTunService } from "../../stores/tun.ts";
import { Button } from "../../ui/Button.tsx";
import { HelpTip } from "../../ui/HelpTip.tsx";
import { Note } from "./parts.tsx";

export function TunService(props: { disabled: boolean }) {
  const asking = signal(false);
  const locked = () => props.disabled || tunBusy() || asking();
  const refresh = () => refreshTunService().catch(error => notify(String(error), "error"));

  async function install() {
    if (locked()) return;
    asking.set(true);
    const repairing = tunStatus().ready;
    const action = repairing ? "tun.repairService" : "tun.authorizeInstallation";
    try {
      const approved = await confirm({
        title: action,
        body: repairing ? "confirmation.repairBody" : "confirmation.installBody",
        confirmLabel: action,
      });
      if (approved && !props.disabled && !tunBusy() && tunStatus().ready === repairing) await installTunService();
    } catch {
      // The failure has been shown.
    } finally {
      asking.set(false);
    }
  }

  async function remove() {
    if (locked() || !tunStatus().ready) return;
    asking.set(true);
    try {
      const approved = await confirm({
        title: "tun.uninstallTunService",
        body: "tun.tunWillBeUnavailableSystem",
        confirmLabel: "tun.uninstallService",
        danger: true,
      });
      if (approved && !props.disabled && !tunBusy() && tunStatus().ready) await uninstallTunService();
    } finally {
      asking.set(false);
    }
  }

  void refresh();

  const small = "h-auto min-h-8 px-2.5 py-[5px] text-caption";
  return (
    <View class="min-h-[52px] flex-row flex-wrap items-center gap-3 border-t border-line py-2.5">
      <View class="min-w-[240px] flex-1">
        <View class="flex-row items-center">
          <Text class="shrink text-body font-medium text-foreground">{t("tun.tunService")}</Text>
          <HelpTip text={t("tun.administratorAuthorizationIsRequiredOnce")} />
        </View>
        <Note text={tx(tunStatus().message)} role="status" />
      </View>
      <View class="ml-auto flex-row flex-wrap items-center gap-2">
        <Button label={t("nodes.test")} class={small} disabled={locked()} onPress={() => void refresh()} />
        <Button
          label={t(
            tunBusy()
              ? "tun.waitingForSystemAuthorization"
              : tunStatus().ready
                ? "tun.repairService"
                : "tun.authorizeInstallation"
          )}
          class={small}
          disabled={locked()}
          onPress={() => void install()}
        />
        <If when={tunStatus().ready}>
          <Button label={t("tun.uninstallService")} class={small} disabled={locked()} onPress={() => void remove()} />
        </If>
      </View>
    </View>
  );
}
