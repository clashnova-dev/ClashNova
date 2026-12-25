// Global shortcuts (components/settings/ShortcutSettings.vue): pressing into a field records the
// next combination.
import {
  effect,
  lifecycle,
  platform,
  signal,
  Text,
  untracked,
  View,
  windowSize,
  type KeyEvent,
  type ViewRef,
} from "nsh";
import { captureShortcut, formatShortcut } from "../../../../src/lib/shortcut-keys.ts";
import { t, tx } from "../../i18n.ts";
import {
  dirty,
  draft,
  ready,
  saveShortcuts,
  saving,
  setDraft,
  setRecording,
  shortcutError,
  shortcutFields,
  status,
  type ShortcutField,
} from "../../stores/shortcuts.ts";
import { Button } from "../../ui/Button.tsx";
import { ToggleSwitch } from "../../ui/ToggleSwitch.tsx";
import { Card, Failure, SettingRow } from "./parts.tsx";

/** The DOM code of a key, where the platform reports none. */
function keyCode(event: KeyEvent) {
  if (event.code) return event.code;
  if (/^[a-z]$/i.test(event.key)) return `Key${event.key.toUpperCase()}`;
  if (/^[0-9]$/.test(event.key)) return `Digit${event.key}`;
  return event.key.toUpperCase();
}

function Field(props: { field: ShortcutField; label: string }) {
  const recording = signal(false);
  let box: ViewRef | undefined;
  const locked = () => !ready() || saving();
  const shown = () =>
    recording() ? t("shortcuts.pressAKeyCombination") : formatShortcut(draft()[props.field], platform.os === "macos");

  function record(on: boolean) {
    if (recording() === on) return;
    recording.set(on);
    void setRecording(on);
  }

  // Leaving the window ends the recording, as the original's field loses its focus then. The global
  // shortcuts are off while recording, so they must not stay off behind the user's back.
  effect(() => {
    if (lifecycle() === "active") return;
    untracked(() => {
      if (!recording()) return;
      box?.blur();
      record(false);
    });
  });

  function onKeyDown(event: KeyEvent) {
    if (!recording()) return;
    const code = keyCode(event);
    if (code === "Tab" || event.key === "Escape") return box?.blur();
    const { control, alt, shift, platform: meta } = event.modifiers;
    if ((event.key === "Backspace" || event.key === "Delete") && !control && !alt && !meta) {
      return setDraft(props.field, "");
    }
    const value = captureShortcut({ code, ctrlKey: control, altKey: alt, shiftKey: shift, metaKey: meta });
    if (!value) return;
    setDraft(props.field, value);
    shortcutError.set("");
    box?.blur();
  }

  return (
    <View
      class={`h-8 w-[260px] max-w-[55%] shrink-0 flex-row items-center gap-1 rounded-field border bg-background pr-1 ${recording() ? "border-accent-text" : "border-border"}`}
    >
      <View
        ref={(view: ViewRef) => (box = view)}
        focusable={!locked()}
        captureKeys={recording() ? "all" : "none"}
        role="textbox"
        accessibilityLabel={props.label}
        accessibilityValue={{ text: shown() }}
        onPress={() => !locked() && box?.focus()}
        onFocus={() => !locked() && record(true)}
        onBlur={() => record(false)}
        onKeyDown={onKeyDown}
        class={`h-full min-w-0 flex-1 justify-center px-2.5 cursor-pointer ${locked() ? "opacity-60" : ""}`}
      >
        <Text class={`truncate text-body ${shown() ? "text-foreground" : "text-muted-foreground"}`}>
          {shown() || t("shortcuts.notSet")}
        </Text>
      </View>
      <Button
        variant="close"
        icon="close"
        iconClass="size-[15px] tint-muted-foreground"
        class="size-[26px]"
        accessibilityLabel={`${t("shortcuts.clearShortcut")} ${props.label}`}
        disabled={locked() || !draft()[props.field]}
        onPress={() => setDraft(props.field, "")}
      />
    </View>
  );
}

export function Shortcuts() {
  return (
    <Card title={t("common.keyboardShortcuts")}>
      <SettingRow label={t("shortcuts.enableGlobalShortcuts")} help={t("shortcuts.worksWhenTheWindowIs")} first>
        <ToggleSwitch
          compact
          checked={draft().enabled}
          label={t("shortcuts.enableGlobalShortcuts")}
          disabled={!ready() || saving()}
          onChange={value => setDraft("enabled", value)}
        />
      </SettingRow>
      <Each of={shortcutFields} key={item => item.key}>
        {item => (
          <SettingRow label={t(item().label)}>
            <Field field={item().key} label={t(item().label)} />
          </SettingRow>
        )}
      </Each>
      <If when={shortcutError()}>
        <Failure text={tx(shortcutError())} />
      </If>
      <View
        class={`flex-row items-center justify-between border-t border-line pt-3 pb-3.5 ${windowSize().width <= 900 ? "gap-3.5" : "gap-4"}`}
      >
        <Text role="status" class="min-w-0 shrink text-caption text-muted-foreground">
          {t(status())}
        </Text>
        <Button
          label={t(saving() ? "shortcuts.saving" : "shortcuts.saveShortcuts")}
          class="shrink-0"
          disabled={!ready() || saving() || !dirty()}
          onPress={() => void saveShortcuts()}
        />
      </View>
    </Card>
  );
}
