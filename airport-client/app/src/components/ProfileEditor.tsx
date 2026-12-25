// components/ProfileEditor.vue: the source file of an added subscription. Nothing is formatted on
// opening, or saving without a change would rewrite the original text. Saving validates it and
// makes the running config, which are kept apart.
import { cleanup, Clipboard, computed, signal, Text, untracked, View } from "nsh";
import { Editor, type EditorDecoration, type EditorRef } from "nsh/base";
import { jsonTokens, prettyJson } from "../../../src/lib/json-highlight.ts";
import type { ExternalProfile } from "../../../src/types/subscription.ts";
import { t, tx } from "../i18n.ts";
import { saveExternalEdit } from "../stores/subscriptions.ts";
import { Button } from "../ui/Button.tsx";
import { Modal } from "../ui/Modal.tsx";

/** What to color the text as. Share links and Base64 stay plain. */
function languageOf(text: string) {
  if (/^\s*[[{]/.test(text.slice(0, 64))) return "json";
  return /^[ \t]*(- )?[\w."'-]+:(\s|$)/m.test(text) ? "yaml" : null;
}

/** The built-in highlighter colors strings and numbers as the theme says, but a JSON key as any
 * other string, and true, false and null as numbers. Those get the Vue editor's colors here. */
const tints = { key: "text-accent-text", bool: "text-danger", null: "text-muted-foreground" } as const;
/** Past this the extra colors are left out, or each pause in typing would stall on a large file. */
const TINT_LIMIT = 256 * 1024;

function tinted(text: string): EditorDecoration[] {
  if (text.length > TINT_LIMIT || languageOf(text) !== "json") return [];
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  let line = 0;
  const position = (offset: number) => {
    while (line + 1 < starts.length && starts[line + 1] <= offset) line++;
    return { line, column: offset - starts[line] };
  };
  const found: EditorDecoration[] = [];
  for (const { start, end, kind } of jsonTokens(text)) {
    if (kind === "str" || kind === "num") continue;
    found.push({ range: { start: position(start), end: position(end) }, class: tints[kind] });
  }
  return found;
}

export function ProfileEditor(props: { profile: ExternalProfile; onClose: () => void }) {
  const profile = untracked(() => props.profile);
  const draft = signal(profile.sourceRaw ?? "");
  const failure = signal("");
  const saving = signal(false);
  const expanded = signal(false);
  const language = computed(() => languageOf(draft()));
  const decorations = signal(tinted(untracked(draft)));
  let editor: EditorRef | undefined;
  let retint: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(retint));

  // The editor carries the colors along as the text moves, so they are redone only after a pause.
  function edited(text: string) {
    draft.set(text);
    clearTimeout(retint);
    retint = setTimeout(() => decorations.set(tinted(text)), 250);
  }

  function replace(text: string) {
    editor?.setValue(text);
    edited(text);
  }

  async function paste() {
    try {
      const text = await Clipboard.readText();
      if (text) replace(text);
    } catch {
      // Nothing to do when the clipboard cannot be read.
    }
  }

  async function save() {
    if (saving() || !draft().trim()) return;
    failure.set("");
    saving.set(true);
    try {
      await saveExternalEdit(profile.id, draft());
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
      drawer
      expanded={expanded()}
      title={t("subscriptions.editNamed", { name: profile.name })}
      onClose={props.onClose}
    >
      <Editor
        ref={value => (editor = value)}
        defaultValue={untracked(draft)}
        language={language()}
        decorations={decorations()}
        accessibilityLabel={t("subscriptions.editTitle")}
        autoFocus
        tabSize={2}
        hardTabs={false}
        folding={false}
        autoClose={false}
        autoIndent={false}
        activeLine={false}
        indentGuides={false}
        scrollBeyondLastLine={false}
        fontSize={13}
        lineHeight={20}
        classes={{
          gutter: "border-r border-line bg-surface pl-3.5 pr-2.5",
          content: "px-3.5 py-3",
          lineNumber: "text-muted-foreground",
        }}
        onChange={event => edited(event.value)}
        class="mt-4 min-h-0 flex-1 overflow-hidden rounded-field border border-border bg-background"
      />
      <If when={failure()}>
        <Text class="mt-3 text-body text-danger" role="alert">
          {tx(failure())}
        </Text>
      </If>
      <View class="mt-4 flex-row items-center justify-end gap-2.5">
        <View class="mr-auto flex-row gap-1.5">
          <Button
            variant="icon"
            large
            icon="clipboardPaste"
            iconClass="size-[18px] tint-muted-foreground group-hover:tint-accent-text"
            disabled={saving()}
            accessibilityLabel={t("subscriptions.editPaste")}
            hint={t("subscriptions.editPaste")}
            onPress={paste}
          />
          <Button
            variant="icon"
            large
            icon="braces"
            iconClass="size-[18px] tint-muted-foreground group-hover:tint-accent-text"
            disabled={saving()}
            accessibilityLabel={t("subscriptions.editFormat")}
            hint={t("subscriptions.editFormat")}
            onPress={() => replace(prettyJson(draft()))}
          />
          <Button
            variant="icon"
            large
            icon={expanded() ? "minimize" : "maximize"}
            iconClass="size-[18px] tint-muted-foreground group-hover:tint-accent-text"
            accessibilityLabel={t(expanded() ? "subscriptions.editCollapse" : "subscriptions.editExpand")}
            hint={t(expanded() ? "subscriptions.editCollapse" : "subscriptions.editExpand")}
            onPress={() => expanded.set(!expanded())}
          />
        </View>
        <Button label={t("common.cancel")} onPress={props.onClose} />
        <Button
          variant="primary"
          label={saving() ? t("connections.generating") : t("lan.save")}
          disabled={saving() || !draft().trim()}
          onPress={save}
        />
      </View>
    </Modal>
  );
}
