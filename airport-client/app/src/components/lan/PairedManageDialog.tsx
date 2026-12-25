// components/lan/PairedManageDialog.vue: the trusted devices, each to be unpaired.
import { Scroll, Text, View, windowSize } from "nsh";
import { Button as Press } from "nsh/base";
import type { LanTrustedDevice } from "../../../../src/lib/lan-transfer.ts";
import { t } from "../../i18n.ts";
import { Icon } from "../../ui/Icon.tsx";
import { tip } from "../../ui/tip.tsx";
import { DialogButton, LanDialog } from "./LanDialog.tsx";

export function PairedManageDialog(props: {
  trusted: LanTrustedDevice[];
  onUnpair: (fingerprint: string) => void;
  onClose: () => void;
}) {
  return (
    <LanDialog
      title={`${t("lan.pairedSection")} · ${props.trusted.length}`}
      icon="shieldCheck"
      class="overflow-hidden"
      style={{ height: Math.min(420, windowSize().height - 64) }}
      onClose={props.onClose}
    >
      <View class="mt-4 min-h-0 flex-1 rounded-field border border-line">
        <Scroll class="flex-1">
          <Each of={props.trusted} key={(device: LanTrustedDevice) => device.fingerprint}>
            {(device, index) => (
              <View class={`flex-row items-center gap-2.5 border-line px-2.5 py-2 ${index() ? "border-t" : ""}`}>
                <View class="size-[30px] shrink-0 items-center justify-center rounded-field bg-surface">
                  <Icon name="shieldCheck" class="size-4 tint-success" />
                </View>
                <View class="min-w-0 flex-1 gap-px">
                  <Text class="truncate text-body font-medium text-foreground">{device().alias}</Text>
                  <Text class="text-caption text-muted-foreground">{`${t("lan.trusted")} · ${device().fingerprint.slice(0, 12)}…`}</Text>
                </View>
                <Press
                  accessibilityLabel={`${t("lan.unpair")} · ${device().alias}`}
                  tooltip={tip(t("lan.unpair"))}
                  onPress={() => props.onUnpair(device().fingerprint)}
                  class="group size-[30px] shrink-0 items-center justify-center rounded-field hover:bg-danger-bg"
                >
                  <Icon name="unlink" class="size-3.5 tint-muted-foreground group-hover:tint-danger" />
                </Press>
              </View>
            )}
          </Each>
          <If when={!props.trusted.length}>
            <Text class="p-4 text-center text-caption text-muted-foreground">{t("lan.noPaired")}</Text>
          </If>
        </Scroll>
      </View>
      <View class="mt-4 flex-row justify-end">
        <DialogButton label={t("common.close")} onPress={props.onClose} />
      </View>
    </LanDialog>
  );
}
