// components/AppIcon.vue: the program's own icon, or a generic window where there is none.
import { computed, Image, linkedSignal, View } from "nsh";
import { createAppIconCache } from "../../../src/lib/app-icon-cache.ts";
import { connections } from "../native.ts";
import { Icon } from "../ui/Icon.tsx";

/** Shared by the list and the popover, and kept while the pages come and go. */
const cachedIcon = createAppIconCache(path => connections.icon(path));

export function AppIcon(props: { path?: string }) {
  const loaded = computed(
    async () => {
      const path = props.path;
      return path ? ((await cachedIcon(path)) ?? "") : "";
    },
    { initialValue: "" }
  );
  // An image that fails to decode falls back to the generic symbol.
  const src = linkedSignal(() => loaded());
  return (
    <View class="size-7 items-center justify-center">
      <If when={src()} else={<Icon name="appWindow" class="size-[17px] tint-muted-foreground" />}>
        <Image src={src()} class="size-7 object-contain" onError={() => src.set("")} />
      </If>
    </View>
  );
}
