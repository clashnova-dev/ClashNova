// One message of a conversation in pages/lan: the text or file bubble, its context menu, the
// progress of a transfer under way and the resend mark of a failed one.
import { Text, View } from "nsh";
import { Button as Press, ContextMenu, MenuItem, MenuSeparator } from "nsh/base";
import type { MessageKey } from "../../../../src/i18n/index.ts";
import type { LanTransferStateName } from "../../../../src/lib/lan-transfer.ts";
import { fileSize, type ChatItem, type Lan } from "../../hooks/useLan.ts";
import { t } from "../../i18n.ts";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { tip } from "../../ui/tip.tsx";
import { FileTypeIcon } from "../FileTypeIcon.tsx";

const states: Record<LanTransferStateName, MessageKey> = {
  PENDING: "lan.statePending",
  WAITING_APPROVAL: "lan.stateWaiting",
  TRANSFERRING: "lan.stateTransferring",
  PAUSED: "lan.statePaused",
  COMPLETED: "lan.stateCompleted",
  FAILED: "lan.stateFailed",
  CANCELED: "lan.stateCanceled",
};
const stateLabel = (state: LanTransferStateName) => (Object.hasOwn(states, state) ? t(states[state]) : state);

export function MessageRow(props: { item: ChatItem; lan: Lan }) {
  const mine = () => props.item.direction === "send";
  const file = () => props.item.text == null;
  const failed = () => props.item.state === "FAILED" || props.item.state === "CANCELED";
  // A bubble with nothing focusable in it is itself a stop, so the keyboard reaches its menu.
  const stop = () => !props.item.live && (!file() || !props.item.savePath);
  const bubble = () =>
    `min-w-0 max-w-[480px] shrink rounded-card border focus-visible:outline-2 focus-visible:outline-ring ${mine() ? "rounded-br-[5px]" : "rounded-bl-[5px]"} ${
      file()
        ? "border-line bg-background px-3.5 py-3"
        : `border-transparent px-[13px] py-[9px] ${mine() ? "bg-nav-on" : "bg-surface"}`
    }`;

  return (
    <View>
      <If when={props.item.time}>
        {/* 8 points under the time plus the 10 between the rows of the conversation. */}
        <Text class="mb-[18px] mt-0.5 self-center text-caption text-muted-foreground">{props.item.time}</Text>
      </If>
      <View class={mine() ? "items-end" : "items-start"}>
        <View class="max-w-[86%] flex-row items-center gap-1.5">
          <If when={mine() && failed()}>
            <Press
              accessibilityLabel={t("lan.resend")}
              tooltip={tip(t("lan.resend"))}
              onPress={() => void props.lan.resend(props.item)}
              class="size-6 shrink-0 items-center justify-center rounded-full hover:bg-danger-bg"
            >
              <Icon name="alert" class="size-[18px] tint-danger" />
            </Press>
          </If>
          <ContextMenu
            // Nothing to do with a transfer still under way.
            disabled={props.item.live}
            class="min-w-0 shrink"
            popupClass="min-w-[168px] rounded-field border border-line bg-background p-[5px] shadow-hover dark:shadow-hover-dark"
            trigger={
              // Selectable on the view that hears the secondary click: on a view further in, the
              // system's selection menu would open over the text instead of this one.
              <View class={bubble()} selectable={!file()} focusable={stop()}>
                <If when={file()} else={<Text class="text-body leading-[1.6] text-foreground">{props.item.text}</Text>}>
                  <FileBody item={props.item} lan={props.lan} />
                </If>
              </View>
            }
          >
            <If when={file()} else={<TextActions item={props.item} lan={props.lan} />}>
              <FileActions item={props.item} lan={props.lan} />
            </If>
          </ContextMenu>
        </View>
      </View>
    </View>
  );
}

function FileBody(props: { item: ChatItem; lan: Lan }) {
  const openable = () => !!props.item.savePath && !props.item.live;
  return (
    <View class="w-[280px] max-w-full">
      <Press
        disabled={!openable()}
        accessibilityLabel={`${t("lan.openFile")} · ${props.item.fileName}`}
        onPress={() => void props.lan.onFile(props.item, "openPath")}
        class="min-h-8 flex-row items-center gap-2.5 rounded-field text-foreground enabled:hover:text-accent-text"
      >
        <View class="h-8 w-9 shrink-0 items-center justify-center">
          <FileTypeIcon name={props.item.fileName} />
        </View>
        <View class="min-w-0 flex-1 gap-[3px]">
          <Text class="truncate text-body font-medium">{props.item.fileName}</Text>
          <View class="mt-0.5 flex-row flex-wrap items-center gap-x-3 gap-y-1">
            <Text class="text-caption text-muted-foreground">{fileSize(props.item.size)}</Text>
            <If when={!props.item.live}>
              <View class="ml-auto flex-row items-center gap-[3px]">
                <If when={props.item.state === "COMPLETED"}>
                  <Icon name="check" class="size-3 tint-success" />
                </If>
                <Text
                  class={`text-caption ${
                    props.item.state === "COMPLETED"
                      ? "text-success"
                      : props.item.state === "FAILED" || props.item.state === "CANCELED"
                        ? "text-danger"
                        : "text-muted-foreground"
                  }`}
                >
                  {stateLabel(props.item.state)}
                </Text>
              </View>
            </If>
          </View>
        </View>
      </Press>
      <If when={props.item.live}>
        <Progress item={props.item} lan={props.lan} />
      </If>
    </View>
  );
}

function Progress(props: { item: ChatItem; lan: Lan }) {
  const progress = () => props.lan.transferProgress(props.item);
  const failed = () => props.item.state === "FAILED" || props.item.state === "CANCELED";
  return (
    <View class="mt-2.5">
      <View
        role="progressbar"
        accessibilityLabel={`${props.item.fileName} · ${stateLabel(props.item.state)}`}
        accessibilityValue={{ min: 0, max: 100, now: progress().percent }}
        class="h-1 overflow-hidden rounded-field bg-line"
      >
        <View class={`h-full ${failed() ? "bg-danger" : "bg-primary"}`} style={{ width: `${progress().percent}%` }} />
      </View>
      <View class="mt-1.5 flex-row items-center justify-between gap-2.5">
        <Text class="text-caption text-muted-foreground">{`${fileSize(progress().done)} / ${fileSize(progress().total)}`}</Text>
        <Text class="text-caption text-muted-foreground">{`${progress().percent}%`}</Text>
      </View>
      <View class="mt-1.5 flex-row items-center gap-1">
        <Text class="min-w-0 flex-1 text-caption text-muted-foreground">{stateLabel(props.item.state)}</Text>
        <If when={props.item.state === "TRANSFERRING"}>
          <TransferButton
            icon="pause"
            label={t("lan.pause")}
            onPress={() => void props.lan.control("pauseTransfer", props.item.id)}
          />
        </If>
        <If when={props.item.state === "PAUSED"}>
          <TransferButton
            icon="play"
            label={t("lan.resume")}
            onPress={() => void props.lan.control("resumeTransfer", props.item.id)}
          />
        </If>
        <TransferButton
          icon="close"
          label={t("lan.cancel")}
          onPress={() => void props.lan.control("cancelTransfer", props.item.id)}
        />
      </View>
    </View>
  );
}

function TransferButton(props: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Press
      accessibilityLabel={props.label}
      tooltip={tip(props.label)}
      onPress={() => props.onPress()}
      class="group size-6 items-center justify-center rounded-field hover:bg-background"
    >
      <Icon name={props.icon} class="size-[13px] tint-muted-foreground group-hover:tint-foreground" />
    </Press>
  );
}

function Action(props: {
  icon: IconName;
  label: string;
  danger?: boolean;
  /** Why it cannot be chosen, where it cannot. */
  unavailable?: string;
  onSelect: () => void;
}) {
  return (
    <MenuItem
      destructive={props.danger}
      disabled={!!props.unavailable}
      tooltip={tip(props.unavailable)}
      onSelect={() => props.onSelect()}
      class={`group min-h-8 flex-row items-center gap-[9px] rounded-field px-[9px] py-1.5 text-foreground disabled:opacity-50 ${
        props.danger
          ? "hover:bg-danger-bg hover:text-danger focus:bg-danger-bg focus:text-danger"
          : "hover:bg-selected hover:text-accent-text focus:bg-selected focus:text-accent-text"
      }`}
    >
      <Icon
        name={props.icon}
        class={`size-[15px] tint-muted-foreground ${props.danger ? "group-hover:tint-danger" : "group-hover:tint-accent-text"}`}
      />
      <Text class="text-body">{props.label}</Text>
    </MenuItem>
  );
}

function TextActions(props: { item: ChatItem; lan: Lan }) {
  return (
    <View>
      <Action icon="copy" label={t("lan.copy")} onSelect={() => void props.lan.copyText(props.item)} />
      <Action icon="clipboardPaste" label={t("lan.paste")} onSelect={() => void props.lan.pasteFiles()} />
      <Action icon="trash" label={t("lan.delete")} danger onSelect={() => void props.lan.remove(props.item)} />
    </View>
  );
}

function FileActions(props: { item: ChatItem; lan: Lan }) {
  const unavailable = () => (props.item.savePath ? undefined : t("native.lanFileUnavailable"));
  return (
    <View>
      <Action
        icon="copy"
        label={t("lan.copy")}
        unavailable={unavailable()}
        onSelect={() => void props.lan.onFile(props.item, "copyFileToClipboard")}
      />
      <Action icon="trash" label={t("lan.delete")} danger onSelect={() => void props.lan.remove(props.item)} />
      <MenuSeparator class="m-1 h-px bg-line" />
      <Action
        icon="file"
        label={t("lan.openFile")}
        unavailable={unavailable()}
        onSelect={() => void props.lan.onFile(props.item, "openPath")}
      />
      <Action
        icon="folderOpen"
        label={t("lan.openFolder")}
        unavailable={unavailable()}
        onSelect={() => void props.lan.onFile(props.item, "revealPath")}
      />
    </View>
  );
}
