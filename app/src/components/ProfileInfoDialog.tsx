// components/ProfileInfoDialog.vue: the name, address and update period of an added subscription.
// Renaming or retiming takes effect at once; a new address downloads the subscription again.
import { signal, Text, untracked, View } from "nsh";
import { autoUpdateOptions } from "../../../src/lib/auto-update-options.ts";
import type { ExternalProfile } from "../../../src/types/subscription.ts";
import { t, tx } from "../i18n.ts";
import { saveExternalInfo } from "../stores/subscriptions.ts";
import { Button } from "../ui/Button.tsx";
import { HelpTip } from "../ui/HelpTip.tsx";
import { Modal } from "../ui/Modal.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { TextField } from "../ui/TextField.tsx";

export function ProfileInfoDialog(props: { profile: ExternalProfile; onClose: () => void }) {
  const profile = untracked(() => props.profile);
  const name = signal(profile.name);
  const url = signal(profile.url);
  const hours = signal(profile.autoUpdateHours || 0);
  const failure = signal("");
  const saving = signal(false);

  async function save() {
    if (saving() || !name().trim()) return;
    failure.set("");
    saving.set(true);
    try {
      await saveExternalInfo(profile.id, name(), url(), hours());
      props.onClose();
    } catch (error) {
      failure.set(error instanceof Error ? error.message : String(error));
    } finally {
      saving.set(false);
    }
  }

  return (
    <Modal open title={t("subscriptions.editInfoTitle")} width="w-[460px]" autoFocus onClose={props.onClose}>
      <View class="mt-4 gap-[18px]">
        <TextField
          label={t("app.subscriptionName")}
          value={name()}
          placeholder={t("app.forExampleEveryday")}
          maxLength={80}
          autoFocus
          disabled={saving()}
          onChange={value => name.set(value)}
          onSubmit={save}
        />
        <TextField
          label={t("app.subscriptionUrl")}
          value={url()}
          placeholder="https://example.com/subscribe"
          keyboardType="url"
          disabled={saving()}
          onChange={value => url.set(value)}
          onSubmit={save}
        />
        {/* Without an address there is nothing to download again on a schedule. */}
        <If when={url().trim()}>
          <View class="flex-row items-center justify-between gap-5 border-t border-line py-3.5">
            <View class="flex-row items-center">
              <Text class="text-body font-semibold text-foreground">{t("subscriptions.autoUpdate")}</Text>
              <HelpTip text={t("subscriptions.autoUpdateHelp")} />
            </View>
            <SelectMenu
              value={String(hours())}
              options={autoUpdateOptions(t)}
              label={t("subscriptions.autoUpdate")}
              disabled={saving()}
              onChange={value => hours.set(Number(value) || 0)}
            />
          </View>
        </If>
        <If when={failure()}>
          <Text class="text-body text-danger" role="alert">
            {tx(failure())}
          </Text>
        </If>
        <View class="flex-row justify-end gap-3 pt-2">
          <Button label={t("common.cancel")} disabled={saving()} onPress={props.onClose} />
          <Button
            variant="primary"
            label={saving() ? t("connections.generating") : t("lan.save")}
            disabled={saving() || !name().trim()}
            onPress={save}
          />
        </View>
      </View>
    </Modal>
  );
}
