// `_showLanSyncSheet` (lib/pages/subscriptions_page.dart): pick a device and take its subscriptions.
import { signal, View } from "nsh";
import { Icon } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { ListTile } from "../components/ListTile.tsx";
import { PlainSheet } from "../components/PlainSheet.tsx";
import { showSnackBar } from "../components/SnackBar.tsx";
import { FilledButton, Gap } from "../components/ui.tsx";
import { AppError } from "../errors.ts";
import { t } from "../i18n.ts";
import { lanHost, type LanDevice } from "../services/lan.ts";
import { lanDevices } from "../stores/lan.ts";
import { applySyncedConfig } from "../stores/subscriptions.ts";

export function LanSyncSheet(props: { open: boolean; onClose: () => void }) {
  const syncing = signal("");
  const sync = async (device: LanDevice) => {
    if (syncing()) return;
    syncing.set(device.fingerprint);
    try {
      const count = await applySyncedConfig(await lanHost.syncPull(device.fingerprint));
      showSnackBar(t("lan.synced", { count }));
      props.onClose();
    } catch (error) {
      const refused = error instanceof AppError && error.key === "msg.lanRejected";
      showSnackBar(t(refused ? "lan.syncRejected" : "lan.syncFailed"));
    } finally {
      syncing.set("");
    }
  };
  return (
    <PlainSheet open={props.open} label={t("lan.sync")} bottom={20} onClose={props.onClose}>
      <Label class="text-on-surface" text={t("lan.sync")} size={17} weight="600" />
      <Gap height={4} />
      <Label class="text-muted-foreground" text={t("lan.syncDesc")} size={13} />
      <Gap height={12} />
      <If when={lanDevices().length === 0}>
        <View class="items-center" style={{ paddingVertical: 24 }}>
          <Label class="text-muted-foreground" text={t("lan.syncNoDevices")} size={13} style={{ textAlign: "center" }} />
        </View>
      </If>
      <Each of={lanDevices()}>
        {device => (
          <View class="overflow-hidden bg-card" style={{ borderRadius: 12, marginVertical: 4 }}>
            <ListTile
              leading={<Icon name="monitorSmartphone" class="tint-primary" />}
              title={device().alias}
              subtitle={<Label class="text-muted-foreground" text={device().address} size={12} />}
              trailing={
                <FilledButton
                  label={t(syncing() === device().fingerprint ? "lan.syncing" : "lan.syncAction")}
                  disabled={syncing() !== ""}
                  onPress={() => void sync(device())}
                />
              }
            />
          </View>
        )}
      </Each>
    </PlainSheet>
  );
}
