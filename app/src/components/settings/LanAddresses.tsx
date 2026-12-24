// The addresses another device would put in its proxy settings, while "allow LAN" is on
// (components/settings/LanProxyAddresses.vue).
import { cleanup, Clipboard, effect, lifecycle, signal, Text, untracked, View } from "nsh";
import { Button as Press } from "nsh/base";
import type { MessageKey } from "../../../../src/i18n/index.ts";
import { validateProxyPort } from "../../../../src/lib/network-settings.ts";
import { t } from "../../i18n.ts";
import { system } from "../../native.ts";
import { HelpTip } from "../../ui/HelpTip.tsx";
import { Icon, type IconName } from "../../ui/Icon.tsx";

function Small(props: { icon: IconName; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Press
      disabled={props.disabled}
      accessibilityLabel={props.label}
      onPress={() => props.onPress()}
      class="group size-[26px] shrink-0 items-center justify-center rounded-control enabled:hover:bg-selected disabled:opacity-50"
    >
      <Icon name={props.icon} class="size-[14px] tint-muted-foreground group-hover:tint-accent-text" />
    </Press>
  );
}

export function LanAddresses(props: { port: string; pending: boolean }) {
  const addresses = signal<{ interface: string; ip: string }[]>([]);
  const loading = signal(false);
  const notice = signal<MessageKey | "">("");
  const feedback = signal<MessageKey | "">("");
  let alive = true;
  cleanup(() => (alive = false));

  const port = () => {
    try {
      return validateProxyPort(props.port);
    } catch {
      return null;
    }
  };
  const endpoint = (ip: string) => (port() ? `${ip}:${port()}` : ip);

  async function refresh() {
    if (untracked(loading)) return;
    feedback.set("");
    loading.set(true);
    try {
      const result = await system.lanAddresses();
      if (!alive) return;
      addresses.set(result);
      notice.set(result.length ? "" : "settings.lanMissing");
    } catch {
      if (!alive) return;
      addresses.set([]);
      notice.set("settings.lanFailed");
    } finally {
      if (alive) loading.set(false);
    }
  }

  async function copy(ip: string) {
    try {
      const outcome = await Clipboard.writeText(endpoint(ip));
      feedback.set(outcome === "failed" ? "error.copyFailed" : "settings.lanCopied");
    } catch {
      feedback.set("error.copyFailed");
    }
  }

  // Read at once and again each time the window is used again: the network may have changed.
  queueMicrotask(() => void refresh());
  let away = false;
  effect(() => {
    if (lifecycle() !== "active") away = true;
    else if (away) {
      away = false;
      untracked(() => queueMicrotask(() => void refresh()));
    }
  });
  // The original also re-reads when the network comes back. Nothing reports that here, so while
  // there is no address to show, look again every few seconds, without the loading line.
  effect(() => {
    if (lifecycle() !== "active" || addresses().length) return;
    const timer = setInterval(() => {
      void system.lanAddresses().then(
        result => {
          if (!alive || !result.length) return;
          addresses.set(result);
          notice.set("");
        },
        () => {}
      );
    }, 5000);
    cleanup(() => clearInterval(timer));
  });

  return (
    <View class="min-h-[52px] flex-row items-center justify-between gap-5 border-t border-line py-2.5">
      <View class="min-w-0 shrink flex-row items-center">
        <Text class="shrink text-body font-medium text-foreground">{t("settings.lanAddress")}</Text>
        <HelpTip text={t(props.pending ? "settings.lanPending" : "settings.lanHint")} />
      </View>
      <View class="min-w-[200px] max-w-[55%] shrink-0 flex-row items-center gap-2">
        <View class="min-w-0 flex-1 items-end gap-1.5">
          <Each of={addresses()} key={(item: { interface: string; ip: string }) => `${item.interface}:${item.ip}`}>
            {address => (
              <View class="flex-row items-center gap-2 rounded-field border border-line bg-surface py-1.5 pr-2 pl-3">
                <View selectable>
                  <Text class="font-mono text-[13px] leading-[1.6] whitespace-nowrap text-strong">
                    {endpoint(address().ip)}
                  </Text>
                </View>
                <Small
                  icon="copy"
                  label={t("settings.copyLanAddress", { address: endpoint(address().ip) })}
                  disabled={loading() || !port()}
                  onPress={() => void copy(address().ip)}
                />
              </View>
            )}
          </Each>
          <If when={loading() || notice() || feedback()}>
            <Text role="status" class="text-caption leading-[1.6] text-muted-foreground">
              {loading() ? t("settings.lanLoading") : t((notice() || feedback()) as MessageKey)}
            </Text>
          </If>
        </View>
        <Small icon="refresh" label={t("settings.refreshLan")} disabled={loading()} onPress={() => void refresh()} />
      </View>
    </View>
  );
}
