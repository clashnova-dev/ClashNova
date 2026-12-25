// What a clashnova:// or clash:// import waits for (the second dialog of AppDialogs.vue).
import { Text, View } from "nsh";
import { t, tx } from "../i18n.ts";
import { busy } from "../stores/core.ts";
import { confirmImport, dismissImport, importError, importRequest, importTarget } from "../stores/deep-link.ts";
import { Button } from "../ui/Button.tsx";
import { Modal } from "../ui/Modal.tsx";

export function ImportLinkDialog() {
  return (
    <If when={importRequest()}>
      <Modal
        open
        title={t("deepLink.importTitle")}
        closeLabel={t("deepLink.close")}
        busy={busy()}
        class="rounded-field"
        onClose={dismissImport}
      >
        <Text class="mb-6 mt-2 text-body text-muted-foreground">
          {t(importTarget() ? "deepLink.importUrlBody" : "deepLink.importBody")}
        </Text>
        <If when={importTarget()}>
          {target => (
            <View class="-mt-3 mb-6 gap-[3px] rounded-field border border-line bg-surface px-3.5 py-[11px]">
              <If when={target().name}>
                <Text class="text-body font-semibold text-foreground">{target().name}</Text>
              </If>
              <Text class="text-body text-muted-foreground">{target().host}</Text>
            </View>
          )}
        </If>
        <If when={importError()}>
          <Text role="alert" class="text-body text-danger">
            {tx(importError())}
          </Text>
        </If>
        <View class="flex-row justify-end gap-3 pt-2">
          <Button label={t("common.cancel")} disabled={busy()} onPress={dismissImport} />
          <Button
            variant="primary"
            label={t(busy() ? "app.importing" : "deepLink.confirmImport")}
            disabled={busy()}
            onPress={() => void confirmImport()}
          />
        </View>
      </Modal>
    </If>
  );
}
