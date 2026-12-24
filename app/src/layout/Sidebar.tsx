// components/ui/SidebarNav.vue: 168pt column with the logo and one row per page. On macOS the
// traffic lights sit in the empty strip above the logo.
import { computed, Image, platform, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import logo from "../assets/logo.png";
import { t } from "../i18n.ts";
import { navigation, openTab, tab } from "../stores/navigation.ts";
import { Icon } from "../ui/Icon.tsx";

// A label wider than its room is drawn smaller, as the Vue sidebar fits them. A system font's
// widths do not scale exactly with its size, so the label is measured again at each new size.
// (`adjustsFontSizeToFit` would leave a shrunk label above the middle of its row.)
function NavLabel(props: { text: string; on: boolean }) {
  const key = () => `${props.on}|${props.text}`;
  const weight = () => (props.on ? "font-semibold" : "");
  const box = signal(0);
  const measured = signal({ key: "", size: 16, width: 0 });
  const size = computed(() => {
    const last = measured();
    if (last.key !== key()) return 16;
    const room = box() - 12.5; // pr-3, and half a point to spare
    return room > 0 && last.width > room ? Math.floor((last.size * room * 10) / last.width) / 10 : last.size;
  });
  const type = () => ({ fontSize: size(), lineHeight: size() * 1.5 });
  return (
    <View class="min-w-0 flex-1" onLayout={e => box.set(e.bounds.size.width)}>
      {/* Measures the label at the current size; never seen. */}
      <Text
        class={`invisible absolute w-[600px] ${weight()}`}
        style={type()}
        onTextLayout={e => measured.set({ key: key(), size: size(), width: e.lines[0]?.bounds.size.width ?? 0 })}
      >
        {props.text}
      </Text>
      <Text
        class={`truncate pr-3 text-center ${weight()} ${props.on ? "text-accent-text" : "text-strong"}`}
        style={type()}
      >
        {props.text}
      </Text>
    </View>
  );
}

export function Sidebar() {
  return (
    <View class="w-[168px] shrink-0 flex-col gap-1 border-r border-line bg-sidebar px-2 pb-2">
      <If when={platform.os === "macos"}>
        <View desktop={{ windowDrag: true }} class="h-7 shrink-0 -mx-2" />
      </If>
      <View desktop={{ windowDrag: true }} class="mb-1.5 min-h-[52px] shrink-0 flex-row items-center gap-[5px] px-1">
        <Image src={logo} class="size-9" />
        <Text class="text-brand font-bold tracking-[-0.025em] text-foreground">ClashNova</Text>
      </View>
      <View class="flex-col gap-1" accessibilityLabel="ClashNova">
        <Each of={navigation} key={item => item.key}>
          {item => {
            // Help is reached from the settings page, and keeps its entry lit.
            const on = () => tab() === item().key || (item().key === "settings" && tab() === "help");
            return (
              <Button
                accessibilityLabel={t(item().label)}
                selected={on()}
                onPress={() => openTab(item().key)}
                class={`group h-11 flex-row items-center gap-2 rounded-field px-2.5 transition-colors hover:bg-hover focus-visible:inset-ring-3 focus-visible:inset-ring-ring ${on() ? "bg-nav-on" : ""}`}
              >
                <Icon
                  name={item().icon}
                  class={`size-[22px] ${on() ? "tint-accent-text" : "tint-muted-foreground group-hover:tint-accent-text"}`}
                />
                <NavLabel text={t(item().label)} on={on()} />
              </Button>
            );
          }}
        </Each>
      </View>
    </View>
  );
}
