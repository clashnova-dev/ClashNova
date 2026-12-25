// components/NotificationHost.vue: one notice above the bottom right corner.
import { createMotion, effect, signal, Text, untracked, View } from "nsh";
import { t, tx } from "../i18n.ts";
import { dismiss, notice } from "../stores/notice.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";

const glyphs = {
  info: { name: "info", tint: "tint-strong" },
  success: { name: "circleCheck", tint: "tint-success" },
  error: { name: "alert", tint: "tint-danger" },
} as const;

export function Toast() {
  // The notice on screen: it stays while it leaves, after the store has let it go.
  const shown = signal(untracked(notice));
  // Rises into place and sinks out again, as the Vue transition does.
  const motion = createMotion({ initial: { opacity: 0, translateY: 8 } });
  const move = (entering: boolean) =>
    motion.play({
      duration: 150,
      keyframes: { opacity: entering ? [0, 1] : [1, 0], translateY: entering ? [8, 0] : [0, 8] },
    });
  let visible = false;
  effect(() => {
    const next = notice();
    untracked(() => {
      if (next) {
        shown.set(next);
        if (!visible) void move(true);
        visible = true;
      } else if (visible) {
        visible = false;
        void move(false).then(({ finished }) => {
          if (finished && !untracked(notice)) shown.set(null);
        });
      }
    });
  });
  return (
    <If when={shown()}>
      {current => (
        <View
          role={current().kind === "error" ? "alert" : "status"}
          style={motion.style}
          class="absolute bottom-[52px] right-6 max-w-[440px] flex-row items-start gap-2.5 rounded-card border border-border bg-background px-4 py-3.5 shadow-popover dark:shadow-popover-dark"
        >
          <Icon name={glyphs[current().kind].name} class={`mt-0.5 size-[19px] ${glyphs[current().kind].tint}`} />
          <Text class="shrink text-body leading-[1.6] text-strong">{tx(current().body)}</Text>
          <Button
            variant="close"
            icon="close"
            iconClass="size-4 tint-muted-foreground"
            class="size-6"
            accessibilityLabel={t("notifications.dismissNotification")}
            onPress={dismiss}
          />
        </View>
      )}
    </If>
  );
}
