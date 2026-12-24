// components/ui/ConfirmationHost.vue.
import { Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { t, tx } from "../i18n.ts";
import { pending } from "../stores/confirmation.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";

export function ConfirmationDialog() {
  return (
    <If when={pending()}>
      {question => (
        <Dialog
          role="alertdialog"
          animation="none"
          autoFocus={false}
          accessibilityLabel={tx(question().title)}
          accessibilityDescription={tx(question().body)}
          onOpenChange={event => {
            if (!event.open) question().settle(false);
          }}
          backdropClass="bg-overlay"
          class="m-auto max-h-[90%] w-[420px] rounded-card border border-border bg-background p-6 shadow-popover dark:shadow-popover-dark"
        >
          <View class="flex-row items-center gap-3">
            <View
              class={`h-8 w-10 items-center justify-center rounded-card ${question().danger ? "bg-danger-bg" : "bg-nav-on"}`}
            >
              <Icon
                name="shieldAlert"
                class={`size-[22px] ${question().danger ? "tint-danger" : "tint-accent-text"}`}
              />
            </View>
            <Text class="flex-1 text-heading font-[650] leading-[1.4] text-foreground" role="header">
              {tx(question().title)}
            </Text>
            <Button
              variant="close"
              icon="close"
              iconClass="size-[18px] tint-muted-foreground"
              class="size-[30px]"
              accessibilityLabel={t("common.close")}
              onPress={() => question().settle(false)}
            />
          </View>
          <Text class="mt-[18px] text-body leading-[1.7] text-muted-foreground">{tx(question().body)}</Text>
          <If when={question().details?.length}>
            <View class="mt-4 gap-1.5 rounded-field border border-line bg-surface py-3 pl-[18px] pr-3.5">
              <Each of={question().details ?? []}>
                {detail => (
                  <View class="flex-row">
                    <Text class="w-3 text-body leading-[1.7] text-foreground">•</Text>
                    <Text class="flex-1 text-body leading-[1.7] text-foreground">{tx(detail())}</Text>
                  </View>
                )}
              </Each>
            </View>
          </If>
          <View class="mt-6 flex-row justify-end gap-2.5">
            <Button label={t("common.cancel")} class="min-w-[84px]" onPress={() => question().settle(false)} />
            <Button
              variant={question().danger ? "danger" : "primary"}
              label={t(question().confirmLabel)}
              class="min-w-[84px]"
              onPress={() => question().settle(true)}
            />
          </View>
        </Dialog>
      )}
    </If>
  );
}
