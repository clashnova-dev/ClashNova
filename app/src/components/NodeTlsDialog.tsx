// components/NodeTlsDialog.vue: the TLS handshake of one node, overridden per subscription.
import { signal, Text, View } from "nsh";
import { Button as Press } from "nsh/base";
import { canEditTls, type TlsOptions } from "../../../src/lib/node-tls.ts";
import { t, tx } from "../i18n.ts";
import { busy } from "../stores/core.ts";
import { selectedNode } from "../stores/nodes.ts";
import { testing } from "../stores/probe.ts";
import { activeId, profiles, saveNodeTls } from "../stores/subscriptions.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Modal } from "../ui/Modal.tsx";
import { SelectMenu } from "../ui/SelectMenu.tsx";
import { TextField } from "../ui/TextField.tsx";
import { tip } from "../ui/tip.tsx";

type Choice = "fingerprint" | "fragment" | "min" | "max";

const fields: { key: Choice; label: "tls.fingerprint" | "tls.fragment" | "tls.min" | "tls.max"; values: string[] }[] = [
  {
    key: "fingerprint",
    label: "tls.fingerprint",
    values: ["unsafe", "chrome", "firefox", "safari", "edge", "ios", "android"],
  },
  { key: "fragment", label: "tls.fragment", values: ["off", "fragment", "record_fragment"] },
  { key: "min", label: "tls.min", values: ["1.2", "1.3"] },
  { key: "max", label: "tls.max", values: ["1.2", "1.3"] },
];

export function NodeTlsButton() {
  const open = signal(false);
  const tag = signal("");
  const draft = signal<TlsOptions>({});
  const error = signal("");
  let profileId = "";

  const active = () => profiles().find(item => item.id === activeId());
  const editable = (): { tag: string; transport?: { type: string } }[] => {
    const profile = active();
    if (!profile) return [];
    try {
      return JSON.parse(profile.raw).outbounds.filter(canEditTls);
    } catch {
      return [];
    }
  };
  const webSocket = () => editable().find(node => node.tag === tag())?.transport?.type === "ws";

  function select(value: string) {
    tag.set(value);
    draft.set({ ...active()?.tlsOverrides?.[value] });
    error.set("");
  }
  function show() {
    profileId = active()!.id;
    select(editable().find(node => node.tag === selectedNode())?.tag ?? editable()[0].tag);
    open.set(true);
  }
  async function save(reset = false) {
    if (busy()) return;
    try {
      const options = Object.fromEntries(
        Object.entries(draft())
          .map(([key, value]) => [key, String(value).trim()])
          .filter(([, value]) => value)
      );
      await saveNodeTls(profileId, tag(), reset ? {} : options);
      open.set(false);
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    }
  }
  const choices = (values: string[]) =>
    ["", ...values].map(value => ({
      value,
      label: !value
        ? t("tls.inherit")
        : value === "off"
          ? t("tls.off")
          : value === "unsafe"
            ? "Native (unsafe)"
            : value,
    }));
  const set = (key: keyof TlsOptions, value: string) => draft.set({ ...draft(), [key]: value });

  return (
    <If when={editable().length}>
      <Press
        disabled={busy() || testing()}
        accessibilityLabel={t("tls.title")}
        tooltip={tip(t("tls.title"))}
        onPress={show}
        class="group size-8 shrink-0 items-center justify-center rounded-field border border-border bg-background enabled:hover:border-selected-border enabled:hover:bg-hover disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-ring"
      >
        <Icon name="sliders" class="size-[17px] tint-strong group-hover:tint-accent-text" />
      </Press>
      <Modal open={open()} width="w-[460px]" title={t("tls.title")} onClose={() => open.set(false)}>
        <View class="mt-4 gap-[18px]">
          <SelectMenu
            value={tag()}
            label={t("chain.node")}
            options={editable().map(node => ({ value: node.tag, label: node.tag }))}
            onChange={select}
          />
          <Each of={fields} key={(field: (typeof fields)[number]) => field.key}>
            {field => (
              <View class="flex-row items-center justify-between gap-5 border-t border-line pt-3.5">
                <Text class="min-w-0 text-body font-semibold text-foreground">{t(field().label)}</Text>
                <SelectMenu
                  value={draft()[field().key] ?? ""}
                  label={t(field().label)}
                  options={choices(field().values)}
                  onChange={value => set(field().key, value)}
                />
              </View>
            )}
          </Each>
          <TextField
            label={t("tls.suites")}
            value={draft().suites ?? ""}
            placeholder={t("tls.inherit")}
            onChange={value => set("suites", value)}
          />
          <TextField
            label="ALPN"
            value={draft().alpn ?? ""}
            placeholder={t("tls.inherit")}
            onChange={value => set("alpn", value)}
          />
          <If when={webSocket()}>
            <TextField
              label="WS Early Data (B)"
              value={draft().early ?? ""}
              placeholder={t("tls.inherit")}
              onChange={value => set("early", value.replace(/\D/g, ""))}
            />
          </If>
          <If when={error()}>
            <Text role="alert" class="text-body text-danger">
              {tx(error())}
            </Text>
          </If>
          <Text class="text-caption text-muted-foreground">{t("tls.next")}</Text>
          <View class="flex-row justify-end gap-3 pt-2">
            <Button disabled={busy()} label={t("tls.reset")} onPress={() => void save(true)} />
            <Button variant="primary" disabled={busy()} label={t("lan.save")} onPress={() => void save()} />
          </View>
        </View>
      </Modal>
    </If>
  );
}
