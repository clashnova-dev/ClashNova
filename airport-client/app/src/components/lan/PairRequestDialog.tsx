// components/lan/PairRequestDialog.vue: another device asks to pair. Escape refuses.
import { Text, View } from "nsh";
import type { LanPairRequest } from "../../../../src/lib/lan-transfer.ts";
import { t } from "../../i18n.ts";
import { DialogButton, LanDialog } from "./LanDialog.tsx";

export function PairRequestDialog(props: {
  request: LanPairRequest;
  responding: boolean;
  onRespond: (accept: boolean) => void;
}) {
  return (
    <LanDialog
      title={t("lan.pairRequestTitle")}
      icon="link2"
      from={props.request.peerAlias}
      onClose={() => props.onRespond(false)}
    >
      <Text class="mb-5 mt-4 text-body leading-[1.6] text-muted-foreground">{t("lan.pairDesc")}</Text>
      <View class="flex-row justify-end gap-2">
        <DialogButton
          icon="close"
          label={t("lan.reject")}
          disabled={props.responding}
          onPress={() => props.onRespond(false)}
        />
        <DialogButton
          primary
          icon="check"
          label={t("lan.accept")}
          disabled={props.responding}
          onPress={() => props.onRespond(true)}
        />
      </View>
    </LanDialog>
  );
}
