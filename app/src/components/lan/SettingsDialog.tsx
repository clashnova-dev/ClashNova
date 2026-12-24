// components/lan/SettingsDialog.vue: the device's name and how it receives.
import { signal, Text, View } from "nsh";
import { Input, Switch } from "nsh/base";
import type { LanSettings } from "../../../../src/lib/lan-transfer.ts";
import { t } from "../../i18n.ts";
import { DialogButton, fieldBox, fieldInput, fieldLabel, LanDialog } from "./LanDialog.tsx";

type Changes = Pick<LanSettings, "alias" | "discoverable" | "acceptIncoming" | "autoAcceptTrusted">;

export function SettingsDialog(props: {
  settings: LanSettings;
  onSave: (changes: Changes) => Promise<boolean>;
  onClose: () => void;
}) {
  const name = signal(props.settings.alias);
  const discoverable = signal(props.settings.discoverable);
  const accept = signal(props.settings.acceptIncoming);
  const autoAccept = signal(props.settings.autoAcceptTrusted);
  const saving = signal(false);

  async function submit() {
    const alias = name().trim();
    if (saving() || !alias) return;
    saving.set(true);
    const saved = await props.onSave({
      alias,
      discoverable: discoverable(),
      acceptIncoming: accept(),
      autoAcceptTrusted: autoAccept(),
    });
    saving.set(false);
    if (saved) props.onClose();
  }

  return (
    <LanDialog title={t("lan.settingsTitle")} icon="cog" onClose={props.onClose}>
      <Text class={fieldLabel}>{t("lan.deviceName")}</Text>
      <View class={fieldBox}>
        <Input
          value={name()}
          placeholder={t("lan.deviceName")}
          accessibilityLabel={t("lan.deviceName")}
          maxLength={64}
          readonly={saving()}
          submitBehavior="submit"
          onSubmit={() => void submit()}
          onChange={event => name.set(event.value)}
          class={fieldInput}
        />
      </View>
      <Toggle label={t("lan.visible")} checked={discoverable()} disabled={saving()} onChange={discoverable.set} />
      <Toggle label={t("lan.acceptIncoming")} checked={accept()} disabled={saving()} onChange={accept.set} />
      <Toggle
        label={t("lan.autoAccept")}
        checked={autoAccept()}
        disabled={saving() || !accept()}
        onChange={autoAccept.set}
      />
      <View class="mt-1.5 flex-row justify-end gap-2">
        <DialogButton label={t("common.cancel")} disabled={saving()} onPress={props.onClose} />
        <DialogButton
          primary
          icon="check"
          label={t("lan.save")}
          disabled={saving() || !name().trim()}
          onPress={() => void submit()}
        />
      </View>
    </LanDialog>
  );
}

/** The dialog's own switch: squarer than the app's, on a line-coloured track. */
function Toggle(props: { label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <View class="mt-5 flex-row items-center gap-2.5">
      <Text class="min-w-0 flex-1 text-body text-foreground">{props.label}</Text>
      <Switch
        checked={props.checked}
        disabled={props.disabled}
        accessibilityLabel={props.label}
        onChange={event => props.onChange(event.checked)}
        class="shrink-0"
        trackClass="h-[22px] w-[38px] rounded-field bg-line p-0.5 transition-colors checked:bg-primary"
        thumbClass="size-[18px] rounded-full bg-primary-foreground shadow-[0_1px_2px_#10182840] transition-transform checked:translate-x-[16px]"
      />
    </View>
  );
}
