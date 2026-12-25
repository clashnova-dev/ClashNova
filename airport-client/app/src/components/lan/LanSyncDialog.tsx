// components/LanSyncDialog.vue: the side that pulls. Lists the devices in sight; "Sync" takes that
// device's subscriptions, once it agrees, and merges them into this machine's.
import { cleanup, signal, Text, Scroll, View } from "nsh";
import { msg } from "../../../../src/i18n/index.ts";
import type { LanDiscoveredDevice } from "../../../../src/lib/lan-transfer.ts";
import { t } from "../../i18n.ts";
import { core } from "../../native.ts";
import { notify } from "../../stores/notice.ts";
import { applyLanSyncPayload } from "../../stores/subscriptions.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Modal } from "../../ui/Modal.tsx";

export function LanSyncDialog(props: { onClose: () => void }) {
  const devices = signal<LanDiscoveredDevice[]>([]);
  const syncing = signal("");
  let closed = false;
  let stop: (() => void) | undefined;
  cleanup(() => {
    closed = true;
    stop?.();
  });

  async function open() {
    await core.lan.start().catch(() => {}); // Already running, or said by the transfer page.
    // Subscribed before the refresh: the list comes back as an event.
    const unlisten = await core.lan.onDevices(list => devices.set(list));
    if (closed) return unlisten();
    stop = unlisten;
    await core.lan.refreshDevices().catch(() => {});
    void core.lan.scanSubnet().catch(() => {});
  }
  void open().catch(() => {});

  async function pull(fingerprint: string) {
    if (syncing()) return;
    syncing.set(fingerprint);
    try {
      const count = await applyLanSyncPayload(await core.lan.syncPull(fingerprint));
      notify(msg("lan.synced", { count }), "success");
      props.onClose();
    } catch (error) {
      const key = error instanceof Error ? error.message : String(error);
      notify(key === "native.lanRejected" ? "lan.syncRejected" : key, "error");
    } finally {
      syncing.set("");
    }
  }

  return (
    <Modal open title={t("lan.sync")} onClose={props.onClose}>
      <If
        when={devices().length}
        else={
          <View class="items-center gap-3 px-4 py-8" role="status">
            <Icon name="inbox" class="size-6 tint-muted-foreground" />
            <Text class="text-center text-body font-medium text-muted-foreground">{t("lan.syncNoDevices")}</Text>
          </View>
        }
      >
        <Scroll class="mt-4 max-h-[360px]">
          <View class="gap-2">
            <Each of={devices()} key={device => device.fingerprint}>
              {device => (
                <View class="flex-row items-center justify-between gap-3 rounded-field border border-border px-3 py-2.5">
                  <View class="min-w-0 flex-1">
                    <Text class="truncate text-body font-bold text-foreground">{device().alias}</Text>
                    <Text class="truncate text-caption text-muted-foreground">{device().address}</Text>
                  </View>
                  <Button
                    variant="primary"
                    disabled={!!syncing()}
                    label={t(syncing() === device().fingerprint ? "lan.syncing" : "lan.syncAction")}
                    onPress={() => void pull(device().fingerprint)}
                  />
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </If>
    </Modal>
  );
}
