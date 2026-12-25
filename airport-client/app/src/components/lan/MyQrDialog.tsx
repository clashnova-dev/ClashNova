// components/lan/MyQrDialog.vue: this device's code, for a phone to scan and connect to directly.
import { Image, Text, View } from "nsh";
import { renderSVG } from "uqr";
import type { LanLocalDevice } from "../../../../src/lib/lan-transfer.ts";
import { t } from "../../i18n.ts";
import { DialogButton, LanDialog } from "./LanDialog.tsx";

/** What the phone reads: enough to connect by unicast, without multicast. */
function payload(device: LanLocalDevice | null) {
  if (!device?.ip || !device.fingerprint) return "";
  return `clashnova://lan?v=1&ip=${device.ip}&port=${device.port}&fp=${device.fingerprint}&alias=${encodeURIComponent(device.alias)}`;
}

export function MyQrDialog(props: { device: LanLocalDevice | null; onClose: () => void }) {
  const code = () => payload(props.device);
  return (
    <LanDialog title={t("lan.myQr")} icon="qrCode" width="w-[320px]" onClose={props.onClose}>
      <If
        when={code()}
        else={<Text class="my-5 text-center text-caption leading-[1.5] text-muted-foreground">{t("lan.qrNoIp")}</Text>}
      >
        <View class="mb-[18px] mt-2.5 items-center gap-3">
          <View class="rounded-card bg-primary-foreground p-2.5">
            <Image
              src={`data:image/svg+xml,${encodeURIComponent(renderSVG(code(), { border: 2 }))}`}
              accessibilityLabel={t("lan.myQr")}
              class="size-[220px]"
            />
          </View>
          <View class="items-center gap-0.5">
            <Text class="text-body font-bold text-foreground">{props.device?.alias}</Text>
            <Text class="text-caption text-muted-foreground">{`${props.device?.ip}:${props.device?.port}`}</Text>
          </View>
          <Text class="text-center text-caption leading-[1.5] text-muted-foreground">{t("lan.myQrHint")}</Text>
        </View>
      </If>
      <View class="flex-row justify-end">
        <DialogButton primary label={t("common.done")} onPress={props.onClose} />
      </View>
    </LanDialog>
  );
}
