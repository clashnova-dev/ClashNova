// The QR share dialog of pages/subscriptions/index.vue.
import { Image, Text, View } from "nsh";
import { encode } from "uqr";
import { t } from "../i18n.ts";
import { Modal } from "../ui/Modal.tsx";

/** The code as a one-colour SVG; the image's tint colours the modules like the page's text. */
function qrImage(text: string): string {
  const code = encode(text, { ecc: "M", border: 2 });
  let path = "";
  code.data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    })
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${code.size} ${code.size}" width="220" height="220" shape-rendering="crispEdges"><path d="${path}" fill="#000"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function ShareDialog(props: { target: { url: string; name: string } | null; onClose: () => void }) {
  return (
    <Modal open={!!props.target} title={t("subscriptions.shareSubscription")} class="w-[360px]" onClose={props.onClose}>
      <Text class="mb-6 mt-2 text-center text-body text-muted-foreground">{t("subscriptions.shareQrHint")}</Text>
      <If when={props.target}>
        {target => (
          <View class="items-center gap-3">
            <View class="rounded-field border border-line bg-primary-foreground p-3">
              <Image src={qrImage(target().url)} class="size-[220px] tint-foreground" />
            </View>
            <Text class="truncate text-body text-muted-foreground">{target().name}</Text>
          </View>
        )}
      </If>
    </Modal>
  );
}
