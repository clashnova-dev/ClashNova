// components/ProfileNodesDialog.vue: nodes pasted as links or Base64 on the left, the ones the
// subscription has on the right, each removable. Saving converts, validates and applies them.
// "Advanced" goes to the source file instead.
import { List, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import type { ExternalProfile } from "../../../src/types/subscription.ts";
import { t, tx } from "../i18n.ts";
import { saveExternalNodes } from "../stores/subscriptions.ts";
import { Button } from "../ui/Button.tsx";
import { Modal } from "../ui/Modal.tsx";

type Row = { tag: string; type: string };

function read(raw: string): { rows: Row[]; failure: string } {
  try {
    const outbounds: any[] = JSON.parse(raw).outbounds ?? [];
    const rows = outbounds
      .filter(o => o && typeof o.server === "string" && o.server && Number.isInteger(o.server_port))
      .map(o => ({ tag: String(o.tag ?? ""), type: String(o.type ?? "") }));
    return { rows, failure: "" };
  } catch {
    return { rows: [], failure: "error.subscriptionNotSingBox" };
  }
}

export function ProfileNodesDialog(props: { profile: ExternalProfile; onAdvanced: () => void; onClose: () => void }) {
  const profile = untracked(() => props.profile);
  const loaded = read(profile.raw);
  const rows = signal(loaded.rows);
  const add = signal("");
  const filter = signal("");
  const failure = signal(loaded.failure);
  const saving = signal(false);
  const shown = () => {
    const query = filter().trim().toLowerCase();
    return query ? rows().filter(row => row.tag.toLowerCase().includes(query)) : rows();
  };

  async function save() {
    if (saving()) return;
    failure.set("");
    saving.set(true);
    try {
      await saveExternalNodes(
        profile.id,
        rows().map(row => row.tag),
        add()
      );
      props.onClose();
    } catch (error) {
      failure.set(error instanceof Error ? error.message : String(error));
    } finally {
      saving.set(false);
    }
  }

  return (
    <Modal
      open
      size="lg"
      title={t("subscriptions.editNodesTitle")}
      head={<Button variant="link" label={t("subscriptions.editNodesAdvanced")} onPress={props.onAdvanced} />}
      onClose={props.onClose}
    >
      <View class="mt-4 min-h-0 flex-1 flex-row gap-[18px]">
        <View class="min-h-0 flex-1">
          <Input
            value={add()}
            multiline
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel={t("subscriptions.editNodesPaste")}
            placeholder={t("subscriptions.editNodesPaste")}
            onChange={event => add.set(event.value)}
            class="min-h-[160px] flex-1 rounded-field border border-border bg-background px-3.5 py-3 font-mono text-body leading-[1.6] text-foreground focus:border-selected-border placeholder:text-muted-foreground"
          />
          <Text class="mt-2.5 text-caption leading-[1.7] text-muted-foreground">
            {t("subscriptions.editNodesAddHint")}
          </Text>
        </View>
        <View class="min-h-0 flex-1">
          <Input
            value={filter()}
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel={t("subscriptions.editNodesFilter")}
            placeholder={t("subscriptions.editNodesFilter")}
            onChange={event => filter.set(event.value)}
            class="h-8 rounded-field border border-border bg-background px-3 text-body text-foreground focus:border-selected-border placeholder:text-muted-foreground"
          />
          <If
            when={shown().length}
            else={
              <Text class="mt-6 text-center text-body text-muted-foreground">{t("subscriptions.editNodesEmpty")}</Text>
            }
          >
            <List
              each={shown()}
              keyExtractor={(row: Row) => row.tag}
              estimatedItemSize={52}
              class="mt-2.5 min-h-0 flex-1"
            >
              {row => (
                <View class="pb-2">
                  <View class="flex-row items-center gap-3 rounded-field bg-surface px-3 py-2.5">
                    <View class="min-w-0 flex-1 flex-row items-center gap-2">
                      <Text class="shrink truncate text-body font-medium text-foreground">{row().tag}</Text>
                      <If when={row().type}>
                        <View class="shrink-0 rounded-control border border-border px-[7px] py-px">
                          <Text class="text-caption text-muted-foreground">{row().type}</Text>
                        </View>
                      </If>
                    </View>
                    <Button
                      variant="icon"
                      icon="trash"
                      iconClass="size-4 tint-muted-foreground group-hover:tint-danger"
                      class="enabled:hover:border-danger-border enabled:hover:bg-danger-bg"
                      accessibilityLabel={t("subscriptions.deleteNode")}
                      hint={t("subscriptions.deleteNode")}
                      onPress={() => rows.set(rows().filter(item => item.tag !== row().tag))}
                    />
                  </View>
                </View>
              )}
            </List>
          </If>
        </View>
      </View>
      <If when={failure()}>
        <Text class="mt-3 text-body text-danger" role="alert">
          {tx(failure())}
        </Text>
      </If>
      <View class="mt-4 flex-row items-center justify-end gap-2.5">
        <Text class="mr-auto text-body text-muted-foreground">
          {t("subscriptions.editNodesCount", { count: rows().length })}
        </Text>
        <Button label={t("common.cancel")} disabled={saving()} onPress={props.onClose} />
        <Button
          variant="primary"
          label={saving() ? t("connections.generating") : t("lan.save")}
          disabled={saving()}
          onPress={save}
        />
      </View>
    </Modal>
  );
}
