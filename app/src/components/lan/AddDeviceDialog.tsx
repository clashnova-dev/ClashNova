// components/lan/AddDeviceDialog.vue: connects to a device by its address.
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "../../i18n.ts";
import { Icon } from "../../ui/Icon.tsx";
import { DialogButton, fieldBox, fieldInput, fieldLabel, LanDialog } from "./LanDialog.tsx";

export function AddDeviceDialog(props: { onAdd: (address: string) => Promise<boolean>; onClose: () => void }) {
  const address = signal("");
  const adding = signal(false);
  async function submit() {
    const value = address().trim();
    if (adding() || !value) return;
    adding.set(true);
    const added = await props.onAdd(value);
    adding.set(false);
    if (added) props.onClose();
  }
  return (
    <LanDialog title={t("lan.addDevice")} icon="plus" centered onClose={props.onClose}>
      <Text class={fieldLabel}>{t("lan.manualAdd")}</Text>
      <View class={fieldBox}>
        <Icon name="link2" class="size-[15px] shrink-0 tint-muted-foreground" />
        <Input
          value={address()}
          placeholder={t("lan.manualPlaceholder")}
          accessibilityLabel={t("lan.manualAdd")}
          keyboardType="url"
          autoCorrect={false}
          autoCapitalize="none"
          readonly={adding()}
          submitBehavior="submit"
          onSubmit={() => void submit()}
          onChange={event => address.set(event.value)}
          class={fieldInput}
        />
      </View>
      <View class="mt-5 flex-row justify-end gap-2">
        <DialogButton label={t("common.cancel")} disabled={adding()} onPress={props.onClose} />
        <DialogButton
          primary
          icon="plus"
          label={t("lan.addDevice")}
          disabled={adding() || !address().trim()}
          onPress={() => void submit()}
        />
      </View>
    </LanDialog>
  );
}
