// lib/pages/lan_page.dart: LanChatPage, the conversation with one device.
import { keyboardFrame, resource, safeAreaInsets, Scroll, signal, View, type ScrollRef } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../components/Icon.tsx";
import { Label, textStyle } from "../components/Label.tsx";
import { IconButton, Page } from "../components/Page.tsx";
import { Gap } from "../components/ui.tsx";
import { errorText } from "../errors.ts";
import { t } from "../i18n.ts";
import { lanHost, type LanMessage } from "../services/lan.ts";
import {
  conversation,
  ensureLan,
  lanDevices,
  lanLive,
  lanRevision,
  lanTrusted,
  resend,
  sendFile,
  sendText,
  type LiveTransfer,
} from "../stores/lan.ts";
import { toast } from "./Lan.tsx";

/** `_fmtSize`. */
export function fileSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit > 0 && value < 10 ? 1 : 0)} ${units[unit]}`;
}

export function LanChatPage(props: { fingerprint: string }) {
  const insets = safeAreaInsets();
  void ensureLan().catch(error => toast(errorText(error)));
  const messages = resource(
    () => ({ revision: lanRevision() }),
    () => conversation(props.fingerprint),
    { initialValue: [] as LanMessage[] }
  );
  const live = () => Object.values(lanLive()).filter(task => task.fingerprint === props.fingerprint);
  const device = () => lanDevices().find(other => other.fingerprint === props.fingerprint);
  const online = () => !!device();
  const alias = () =>
    device()?.alias ?? lanTrusted().find(peer => peer.fingerprint === props.fingerprint)?.alias ?? props.fingerprint;

  const draft = signal("");
  const sending = signal(false);

  let list: ScrollRef | undefined;
  // `_scrollToEnd`: the list follows its end for a moment after something was sent, while what was
  // sent is laid out.
  let followUntil = 0;
  const follow = () => {
    followUntil = Date.now() + 600;
    list?.scrollToEnd({ animated: false });
  };
  const laidOut = () => {
    if (Date.now() < followUntil) list?.scrollToEnd({ animated: false });
  };

  const send = async () => {
    const text = draft().trim();
    if (!text || sending() || !online()) return;
    sending.set(true);
    try {
      await sendText(props.fingerprint, text);
      draft.set("");
      follow();
    } catch (error) {
      toast(errorText(error));
    } finally {
      sending.set(false);
    }
  };
  const attach = async () => {
    if (!online()) return;
    try {
      const path = await lanHost.pickFile();
      if (!path) return;
      follow();
      await sendFile(props.fingerprint, path);
      follow();
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <Page title={alias()} back>
      <View class="flex-1 bg-selected">
        <If
          when={messages().length > 0 || live().length > 0}
          else={
            <View class="flex-1 items-center justify-center">
              <Label class="text-muted-foreground" text={t("lan.emptyChat")} size={13} />
            </View>
          }
        >
          <Scroll class="flex-1" ref={node => (list = node)}>
            <View style={{ padding: 14 }} onLayout={laidOut}>
              <Each of={messages()}>{message => <Bubble message={message()} />}</Each>
              <Each of={live()}>{task => <LiveBubble task={task()} />}</Each>
            </View>
          </Scroll>
        </If>

        {/* The keyboard's height covers the home indicator's. */}
        <View style={{ paddingBottom: Math.max(insets().bottom, keyboardFrame().height) }}>
          <View class="flex-row items-center border-line bg-background" style={{ padding: 8, borderTopWidth: 1 }}>
            <IconButton
              icon="paperclip"
              size={22}
              label={t("lan.sendFile")}
              disabled={!online()}
              onPress={() => void attach()}
            />
            <View class="flex-1">
              <Composer value={draft()} enabled={online()} onChange={draft.set} onSubmit={() => void send()} />
            </View>
            <View style={{ paddingLeft: 4 }}>
              <View
                role="button"
                accessibilityLabel={t("lan.send")}
                accessibilityState={{ disabled: !online() || sending() }}
                onPress={() => void send()}
                class={`items-center justify-center rounded-full active:opacity-90 ${online() && !sending() ? "bg-primary" : "bg-muted-foreground"}`}
                style={{ width: 36, height: 36 }}
              >
                <Icon name="arrowUp" size={20} class="tint-primary-foreground" />
              </View>
            </View>
          </View>
        </View>
      </View>
    </Page>
  );
}

/** The message field: one to four lines, sent by the keyboard's Send key. */
function Composer(props: { value: string; enabled: boolean; onChange: (value: string) => void; onSubmit: () => void }) {
  const focused = signal(false);
  const lines = signal(1);
  const border = () => (focused() ? 1.5 : 1);
  return (
    <View
      class={`justify-center bg-mobile-popover ${
        focused() ? "border-selected-border" : props.enabled ? "border-border" : "border-on-surface/38"
      }`}
      style={{
        // Flutter's dense outlined field: a 24 line with 12 above and below.
        minHeight: 48,
        // Enabled it takes the theme's 8 radius, disabled the 20 its own `border` gives.
        borderRadius: props.enabled ? 8 : 20,
        borderWidth: border(),
        paddingHorizontal: 12 - border(),
        paddingVertical: 12 - border(),
      }}
    >
      <Input
        value={props.value}
        readonly={!props.enabled}
        multiline
        returnKeyType="send"
        submitBehavior="blurAndSubmit"
        autoCorrect
        accessibilityLabel={t("lan.messageHint")}
        onChange={event => props.onChange(event.value)}
        onFocus={() => focused.set(true)}
        onBlur={() => focused.set(false)}
        onSubmit={() => props.onSubmit()}
        onContentSizeChange={event => lines.set(Math.min(4, Math.max(1, Math.round(event.size.height / 24))))}
        class="text-foreground caret-primary"
        style={{ ...textStyle(16, "400", { height: null, spacing: 0.5 }), height: lines() * 24, padding: 0, lineHeight: 24 }}
      />
      <If when={props.value === ""}>
        <View
          class="absolute justify-center"
          accessibilityElementsHidden
          style={{ pointerEvents: "none", left: 12 - border(), right: 0, top: 0, bottom: 0 }}
        >
          <Label
            class={props.enabled ? "text-field-label" : "text-on-surface/38"}
            text={t("lan.messageHint")}
            size={16}
            spacing={0.5}
            height={null}
          />
        </View>
      </If>
    </View>
  );
}

function Bubble(props: { message: LanMessage }) {
  const mine = () => props.message.direction === "send";
  const file = () => props.message.text === null;
  return (
    <View class="flex-row items-center" style={{ justifyContent: mine() ? "flex-end" : "flex-start" }}>
      <If when={mine() && props.message.state === "FAILED"}>
        <View
          role="button"
          accessibilityLabel={t("lan.resend")}
          onPress={() => void resend(props.message).catch(error => toast(errorText(error)))}
          class="items-center justify-center rounded-full active:bg-hover"
          style={{ width: 30, height: 30, marginRight: 2 }}
        >
          <Icon name="circleAlert" size={20} class="tint-bad" />
        </View>
      </If>
      <View
        class={!file() && mine() ? "bg-primary" : "bg-card"}
        style={{ marginVertical: 4, paddingHorizontal: 12, paddingVertical: 9, maxWidth: 280, flexShrink: 1, borderRadius: 14 }}
      >
        <If
          when={file()}
          else={
            <Label class={mine() ? "text-primary-foreground" : "text-foreground"} text={props.message.text ?? ""} />
          }
        >
          <View class="flex-row items-center">
            <Icon name="file" size={22} class="tint-primary" />
            <Gap width={10} />
            <View style={{ flexShrink: 1 }}>
              <Label class="truncate text-foreground" text={props.message.fileName || "file"} size={13} weight="500" />
              <Gap height={2} />
              <Label
                class="text-muted-foreground"
                text={`${fileSize(props.message.size)} · ${t(props.message.state === "COMPLETED" ? "lan.completed" : "lan.failed")}`}
                size={11}
              />
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}

/** A file or text on its way, with how far it is. */
function LiveBubble(props: { task: LiveTransfer }) {
  const percent = () => (props.task.size > 0 ? Math.min(100, (props.task.done / props.task.size) * 100) : 0);
  return (
    <View class="flex-row" style={{ justifyContent: props.task.direction === "send" ? "flex-end" : "flex-start" }}>
      <View class="bg-card" style={{ marginVertical: 4, padding: 10, width: "100%", maxWidth: 300, borderRadius: 14 }}>
        <Label class="truncate text-foreground" text={props.task.fileName} size={13} weight="500" />
        <Gap height={6} />
        <View class="overflow-hidden bg-line" style={{ height: 4, borderRadius: 4 }}>
          <View class="bg-primary" style={{ height: 4, width: `${percent()}%` }} />
        </View>
        <Gap height={4} />
        <Label
          class="text-muted-foreground"
          text={`${fileSize(props.task.done)} / ${fileSize(props.task.size)} · ${t("lan.sending")}`}
          size={11}
        />
      </View>
    </View>
  );
}
