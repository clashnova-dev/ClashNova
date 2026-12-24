// The right side of pages/lan: who the conversation is with, its messages and the composer.
import { List, Text, View, type InputRef, type ListRef } from "nsh";
import { Button as Press, Input } from "nsh/base";
import { MAX_TEXT_BYTES } from "../../../../src/lib/lan-transfer.ts";
import type { ChatItem, Lan, Peer } from "../../hooks/useLan.ts";
import { t } from "../../i18n.ts";
import { Icon } from "../../ui/Icon.tsx";
import { tip } from "../../ui/tip.tsx";
import { MessageRow } from "./MessageRow.tsx";
import { deviceIcon, Dot, IconAction } from "./parts.tsx";

export function Conversation(props: { lan: Lan; listRef: (list: ListRef) => void }) {
  return (
    <If
      when={props.lan.peer()}
      else={
        <View class="flex-1 items-center justify-center gap-3 bg-background p-7">
          <View class="mb-1 size-[58px] items-center justify-center rounded-card bg-surface">
            <Icon name="messageSquare" class="size-[27px] tint-strong" />
          </View>
          <Text class="text-center text-body font-medium text-foreground">{t("lan.pickChat")}</Text>
          <Text class="max-w-[230px] text-center text-caption leading-[1.7] text-muted-foreground">
            {t("lan.pairToStart")}
          </Text>
        </View>
      }
    >
      {peer => (
        <View class="min-h-0 flex-1">
          <Head lan={props.lan} peer={peer()} />
          <If
            when={props.lan.timeline().length}
            else={
              <View class="min-h-[140px] flex-1 items-center justify-center gap-2.5 bg-surface/65 px-6 py-5">
                <Icon name="messageSquare" class="size-[26px] tint-muted-foreground" />
                <Text class="text-center text-caption text-muted-foreground">{t("lan.emptyChat")}</Text>
              </View>
            }
          >
            <List
              each={props.lan.timeline()}
              ref={props.listRef}
              keyExtractor={(item: ChatItem) => `${item.id}-${item.direction}`}
              estimatedItemSize={64}
              initialScrollAtEnd
              maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 40 }}
              contentStyle={{ paddingVertical: 20, paddingHorizontal: 24, gap: 10 }}
              class="min-h-0 flex-1 bg-surface/65"
            >
              {item => <MessageRow item={item()} lan={props.lan} />}
            </List>
          </If>
          <Composer lan={props.lan} />
        </View>
      )}
    </If>
  );
}

function Head(props: { lan: Lan; peer: Peer }) {
  return (
    <View class="min-h-14 flex-row items-center gap-[9px] border-b border-line bg-background px-5 py-2.5">
      <View class="h-7 w-6 shrink-0 items-center justify-center">
        <Icon name={deviceIcon(props.peer.deviceType)} class="size-[18px] tint-muted-foreground" />
      </View>
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class="truncate text-body font-semibold text-foreground" role="header" tooltip={tip(props.peer.alias)}>
          {props.peer.alias}
        </Text>
        <View class="flex-row items-center gap-[5px]">
          <Dot on={props.peer.online} />
          <Text class="shrink truncate text-caption text-muted-foreground" tooltip={tip(props.peer.address)}>
            {t(props.peer.online ? "lan.peerOnline" : "lan.peerOffline") +
              (props.peer.address ? ` · ${props.peer.address}` : "")}
          </Text>
        </View>
      </View>
      <IconAction
        icon="unlink"
        label={t("lan.unpair")}
        danger
        onPress={() => void props.lan.unpair(props.peer.fingerprint)}
      />
    </View>
  );
}

function Composer(props: { lan: Lan }) {
  const sendable = () => props.lan.canSend() && props.lan.draftValid() && !props.lan.sending();
  let input: InputRef | undefined;
  return (
    <View class="min-h-16 flex-row items-center gap-2 border-t border-line bg-background px-5 py-3">
      <IconAction
        icon="paperclip"
        iconClass="size-[18px]"
        label={t("lan.send")}
        disabled={!props.lan.canSend()}
        onPress={() => void props.lan.pickAndSend()}
      />
      <View class="min-w-0 flex-1 flex-row items-end gap-2 rounded-field border border-transparent bg-surface/70 p-1.5 hover:border-line focus-within:border-border">
        <Input
          multiline
          value={props.lan.draft()}
          placeholder={t(props.lan.canSend() ? "lan.msgPlaceholder" : "lan.pairToStart")}
          accessibilityLabel={t("lan.msgPlaceholder")}
          readonly={!props.lan.canSend()}
          maxLength={MAX_TEXT_BYTES}
          submitBehavior="submit"
          onSubmit={() => void props.lan.sendText()}
          onChange={event => props.lan.draft.set(event.value)}
          // Files copied in a file manager, or a picture, are sent rather than typed: their names
          // must not land in the box, so every paste comes here and only text goes in.
          ref={(node: InputRef) => (input = node)}
          pasteBehavior="report"
          onPaste={event => {
            if (event.uris.length || event.files.length) void props.lan.pasteFiles();
            else if (event.text) input?.insertText(event.text);
          }}
          class={`h-7 min-w-0 flex-1 bg-transparent px-0 py-1 text-body leading-[1.5] text-foreground placeholder:text-muted-foreground ${props.lan.canSend() ? "" : "opacity-70"}`}
        />
        <Press
          disabled={!sendable()}
          accessibilityLabel={t("lan.sendMessage")}
          tooltip={tip(t("lan.sendMessage"))}
          onPress={() => void props.lan.sendText()}
          class={`size-7 shrink-0 items-center justify-center rounded-field ${sendable() ? "bg-primary hover:bg-primary-hover" : ""}`}
        >
          <Icon name="arrowUp" class={`size-4 ${sendable() ? "tint-primary-foreground" : "tint-muted-foreground"}`} />
        </Press>
      </View>
    </View>
  );
}
