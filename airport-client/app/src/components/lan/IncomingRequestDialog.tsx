// components/lan/IncomingRequestDialog.vue: text or files from a device that is not paired, taken
// one request at a time. Escape refuses.
import { Scroll, Text, View } from "nsh";
import type { LanIncomingRequest } from "../../../../src/lib/lan-transfer.ts";
import { fileSize } from "../../hooks/useLan.ts";
import { t } from "../../i18n.ts";
import { FileTypeIcon } from "../FileTypeIcon.tsx";
import { DialogButton, LanDialog } from "./LanDialog.tsx";

export function IncomingRequestDialog(props: {
  request: LanIncomingRequest;
  responding: boolean;
  onRespond: (accept: boolean) => void;
}) {
  return (
    <LanDialog
      title={t(props.request.text != null ? "lan.incomingTextTitle" : "lan.incomingTitle")}
      icon="radio"
      from={props.request.peerAlias}
      note={fileSize(props.request.totalSize)}
      onClose={() => props.onRespond(false)}
    >
      <If
        when={props.request.text != null}
        else={
          <View class="my-4 rounded-field bg-surface px-3 py-1">
            <Scroll class="max-h-[192px]">
              <Each of={props.request.files} key="index">
                {file => (
                  <View class="flex-row items-center gap-2 py-[9px]">
                    <FileTypeIcon name={file().name} size={18} />
                    <Text class="min-w-0 flex-1 truncate text-caption text-foreground">{file().name}</Text>
                    <Text class="shrink-0 text-caption text-muted-foreground">{fileSize(file().size)}</Text>
                  </View>
                )}
              </Each>
            </Scroll>
          </View>
        }
      >
        <View class="my-4 rounded-field bg-surface p-3">
          <Scroll class="max-h-[216px]">
            <View selectable>
              <Text class="text-body leading-[1.6] text-foreground">{props.request.text}</Text>
            </View>
          </Scroll>
        </View>
      </If>
      <View class="flex-row justify-end gap-2">
        <DialogButton
          icon="close"
          label={t("lan.reject")}
          disabled={props.responding}
          onPress={() => props.onRespond(false)}
        />
        <DialogButton
          primary
          icon="check"
          label={t("lan.accept")}
          disabled={props.responding}
          onPress={() => props.onRespond(true)}
        />
      </View>
    </LanDialog>
  );
}
