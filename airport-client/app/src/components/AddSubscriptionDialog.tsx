// The "add subscription" dialog of components/AppDialogs.vue.
import { Picker, signal, Text, View } from "nsh";
import { autoUpdateOptions } from "../../../src/lib/auto-update-options.ts";
import { t, tx } from "../i18n.ts";
import { addProfile, busy, type Draft } from "../stores/subscriptions.ts";
import { Button } from "../ui/Button.tsx";
import { HelpTip } from "../ui/HelpTip.tsx";
import { Modal } from "../ui/Modal.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { TextField } from "../ui/TextField.tsx";

export function AddSubscriptionDialog(props: { open: boolean; onClose: () => void }) {
  const name = signal("");
  const url = signal("");
  const file = signal<Draft["file"]>(null);
  const hours = signal(0);
  const failure = signal("");

  function close() {
    if (busy()) return;
    name.set("");
    url.set("");
    file.set(null);
    hours.set(0);
    failure.set("");
    props.onClose();
  }

  async function chooseFile() {
    try {
      const [picked] = await Picker.pickFiles({
        filters: [{ name: "subscription", extensions: ["json", "yaml", "yml", "txt", "conf", "ini", "list"] }],
        maxSize: 2 * 1024 * 1024,
      });
      if (!picked) return;
      if (!picked.file) return failure.set("error.subscriptionTooLarge");
      const chosen = picked.file;
      file.set({ name: picked.name, text: () => chosen.text() });
    } catch (error) {
      failure.set(error instanceof Error ? error.message : String(error));
    }
  }

  async function submit() {
    failure.set("");
    try {
      if (await addProfile({ name: name(), url: url(), file: file(), autoUpdateHours: hours() })) close();
    } catch (error) {
      failure.set(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <Modal open={props.open} title={t("subscriptions.add")} busy={busy()} autoFocus onClose={close}>
      <View class="mt-[18px] gap-[18px]">
        <TextField
          label={t("app.subscriptionName")}
          value={name()}
          placeholder={t("app.forExampleEveryday")}
          maxLength={80}
          autoFocus
          disabled={busy()}
          onChange={value => name.set(value)}
          onSubmit={submit}
        />
        <TextField
          label={t("app.subscriptionUrl")}
          value={url()}
          placeholder="https://example.com/subscribe"
          keyboardType="url"
          disabled={busy() || !!file()}
          onChange={value => url.set(value)}
          onSubmit={submit}
        />
        <View class="flex-row flex-wrap items-center gap-3">
          <Text class="text-body text-muted-foreground">{t("app.orImportALocalFile")}</Text>
          {/* A file picker in the Vue dialog, a line of text high rather than a button. */}
          <Button
            variant="link"
            icon="plus"
            label={file()?.name ?? t("app.chooseFile")}
            class="min-h-0 gap-1.5 py-0"
            disabled={busy()}
            onPress={chooseFile}
          />
          <If when={file()}>
            <Button variant="link" label={t("app.useAUrlInstead")} onPress={() => file.set(null)} />
          </If>
        </View>
        {/* A file has no address to download again, so the schedule applies to addresses only. */}
        <If when={!file()}>
          <View class="flex-row items-center justify-between gap-5 border-t border-line py-3.5">
            <View class="flex-row items-center">
              <Text class="text-body font-semibold text-foreground">{t("subscriptions.autoUpdate")}</Text>
              <HelpTip text={t("subscriptions.autoUpdateHelp")} />
            </View>
            <SelectMenu
              value={String(hours())}
              options={autoUpdateOptions(t)}
              label={t("subscriptions.autoUpdate")}
              disabled={busy()}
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
          <Button label={t("common.cancel")} disabled={busy()} onPress={close} />
          <Button
            variant="primary"
            label={busy() ? t("app.importing") : t("app.importUse")}
            disabled={busy()}
            onPress={submit}
          />
        </View>
      </View>
    </Modal>
  );
}
