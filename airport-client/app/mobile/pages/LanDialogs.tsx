// The requests waiting for an answer: pairing and transfers while a LAN device list is up
// (lib/pages/lan_page.dart), a pull of the subscriptions on any page (lib/lan_sync_host.dart).
import { AlertDialog } from "../components/AlertDialog.tsx";
import { Label } from "../components/Label.tsx";
import { t } from "../i18n.ts";
import {
  answerIncoming,
  answerPair,
  answerSync,
  incomingRequests,
  lanScreens,
  pairRequests,
  syncRequests,
} from "../stores/lan.ts";
import { buildSyncPayload } from "../stores/subscriptions.ts";
import { fileSize } from "./LanChat.tsx";

/** The dialog's content: bodyMedium in the on-surface-variant color. */
function Content(props: { text: string }) {
  return <Label class="text-field-label" text={props.text} />;
}

export function LanDialogs() {
  const pair = () => (lanScreens() > 0 ? pairRequests()[0] : undefined);
  const incoming = () => (lanScreens() > 0 && !pair() ? incomingRequests()[0] : undefined);
  const sync = () => syncRequests()[0];
  const incomingBody = () => {
    const request = incoming();
    if (!request) return "";
    const body = request.text ?? request.files.map(file => `${file.name} · ${fileSize(file.size)}`).join("\n");
    return `${t("lan.from")} ${request.alias}\n\n${body}`;
  };
  return (
    <>
      <AlertDialog
        standard
        dismissible={false}
        open={!!pair()}
        title={t("lan.pairRequest")}
        onClose={() => {}}
        actions={[
          { label: t("lan.reject"), onPress: () => void answerPair(false) },
          { label: t("lan.accept"), onPress: () => void answerPair(true), filled: true },
        ]}
      >
        <Content text={`${t("lan.from")} ${pair()?.alias ?? ""}\n${t("lan.pairDesc")}`} />
      </AlertDialog>

      <AlertDialog
        standard
        dismissible={false}
        open={!!incoming()}
        title={incoming()?.text != null ? t("lan.incomingText") : t("lan.incomingTitle")}
        onClose={() => {}}
        actions={[
          { label: t("lan.reject"), onPress: () => void answerIncoming(false) },
          { label: t("lan.accept"), onPress: () => void answerIncoming(true), filled: true },
        ]}
      >
        <Content text={incomingBody()} />
      </AlertDialog>

      <AlertDialog
        standard
        tinted
        dismissible={false}
        open={!!sync()}
        title={t("lan.syncReqTitle")}
        onClose={() => {}}
        actions={[
          { label: t("common.cancel"), onPress: () => void answerSync(false, buildSyncPayload) },
          { label: t("common.allow"), onPress: () => void answerSync(true, buildSyncPayload), filled: true },
        ]}
      >
        <Content text={`${t("lan.syncReqBody", { alias: sync()?.alias ?? "" })}\n\n${t("lan.syncReqHint")}`} />
      </AlertDialog>
    </>
  );
}
