// lib/pages/node_tls_dialog.dart: the TLS settings of one node of a subscription.
import { signal, View, type JSX } from "nsh";
import { AppDialog } from "../components/AppDialog.tsx";
import { Icon } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { Select } from "../components/Select.tsx";
import { TextField } from "../components/TextField.tsx";
import { Divider, FilledButton, Gap, OutlinedButton } from "../components/ui.tsx";
import type { Outbound, TlsOptions } from "../core/index.ts";
import { t } from "../i18n.ts";
import { saveNodeTls, selectedNodeId, type ExternalSub } from "../stores/subscriptions.ts";

const choices: [field: string, values: string[]][] = [
  ["fingerprint", ["unsafe", "chrome", "firefox", "safari", "edge", "ios", "android"]],
  ["fragment", ["off", "fragment", "record_fragment"]],
  ["min", ["1.2", "1.3"]],
  ["max", ["1.2", "1.3"]],
];

const choiceLabel = (value: string) => (value === "off" ? t("tls.off") : value === "unsafe" ? "Native (unsafe)" : value);

function Field(props: { label: string; children: JSX.Element }) {
  return (
    <View style={{ paddingBottom: 14 }}>
      <Label class="truncate text-muted-foreground" text={props.label} size={13} weight="600" />
      <Gap height={6} />
      {props.children}
    </View>
  );
}

/** The dialog's state; `show` opens it for the editable nodes of a subscription. */
export function createNodeTlsDialog() {
  const shown = signal(false);
  const target = signal<{ sub: ExternalSub; nodes: Outbound[] } | null>(null);
  const tag = signal("");
  const draft = signal<TlsOptions>({});
  const saving = signal(false);
  const error = signal<string | null>(null);

  const select = (value: string) => {
    tag.set(value);
    draft.set({ ...(target()!.sub.tlsOverrides[value] ?? {}) });
    error.set(null);
  };
  const change = (field: string, value: string) => draft.set({ ...draft(), [field]: value });
  const show = (sub: ExternalSub, nodes: Outbound[]) => {
    target.set({ sub, nodes });
    const selected = selectedNodeId();
    select(nodes.some(node => node.tag === selected) ? selected : nodes[0]!.tag);
    saving.set(false);
    shown.set(true);
  };
  const save = async (reset: boolean) => {
    if (saving()) return;
    saving.set(true);
    const options: TlsOptions = {};
    if (!reset) {
      for (const [field, value] of Object.entries(draft())) if (value.trim()) options[field] = value.trim();
    }
    const failure = await saveNodeTls(target()!.sub, tag(), options);
    saving.set(false);
    if (failure === null) shown.set(false);
    else error.set(failure);
  };

  const texts = () => {
    const node = target()?.nodes.find(other => other.tag === tag());
    const transport = node?.transport as { type?: string } | undefined;
    return [
      { field: "suites", label: t("tls.suites") },
      { field: "alpn", label: "ALPN" },
      ...(transport?.type === "ws" ? [{ field: "early", label: "WS Early Data (B)" }] : []),
    ];
  };

  function Dialog() {
    return (
      <AppDialog
        scrollable
        open={shown()}
        title={t("tls.title")}
        subtitle={t("tls.next")}
        onClose={() => shown.set(false)}
        actions={
          <>
            <View class="flex-1">
              <OutlinedButton
                label={t("common.cancel")}
                onPress={() => {
                  if (!saving()) shown.set(false);
                }}
              />
            </View>
            <View class="flex-1">
              <FilledButton label={t("common.save")} disabled={saving()} onPress={() => void save(false)} />
            </View>
          </>
        }
      >
        <If when={target()}>
          <Select
            icon="server"
            sheetTitle={t("nodes.title")}
            height={44}
            value={tag()}
            onChange={select}
            options={target()!.nodes.map(node => ({ value: node.tag, label: node.tag }))}
          />
          <Gap height={16} />
          <Divider />
          <Gap height={16} />
          <Each of={choices}>
            {choice => (
              <Field label={t(`tls.${choice()[0]}`)}>
                <Select
                  sheetTitle={t(`tls.${choice()[0]}`)}
                  value={draft()[choice()[0]] ?? ""}
                  onChange={value => change(choice()[0], value)}
                  options={[
                    { value: "", label: t("tls.inherit") },
                    ...choice()[1].map(value => ({ value, label: choiceLabel(value) })),
                  ]}
                />
              </Field>
            )}
          </Each>
          <Each of={texts()} key={item => `${tag()} ${item.field}`}>
            {item => (
              <Field label={item().label}>
                <TextField
                  form
                  label={item().label}
                  placeholder={t("tls.inherit")}
                  keyboardType={item().field === "early" ? "number-pad" : "default"}
                  value={draft()[item().field] ?? ""}
                  onChange={value => change(item().field, value)}
                />
              </Field>
            )}
          </Each>
          <If when={error()}>
            <View class="flex-row rounded-lg bg-bad/10" style={{ padding: 12, marginBottom: 10 }}>
              <Icon name="circleAlert" size={18} class="tint-bad" />
              <Gap width={8} />
              <View class="flex-1">
                <Label class="text-bad" text={error()!} size={13} height={1.4} />
              </View>
            </View>
          </If>
          <View
            role="button"
            onPress={() => void save(true)}
            class="flex-row items-center self-start rounded-lg active:bg-hover"
            style={{ height: 44, paddingHorizontal: 4 }}
          >
            <Icon name="rotateCcw" size={16} class="tint-muted-foreground" />
            <Gap width={8} />
            <Label class="text-muted-foreground" text={t("tls.reset")} weight="500" spacing={0.1} height={null} />
          </View>
        </If>
      </AppDialog>
    );
  }

  return { show, Dialog };
}
