// components/ui/SearchField.vue: a magnifier, the query, a button that clears it, and where the
// page offers them the switches for how the query is read.
import { View } from "nsh";
import { Button as Press, Input } from "nsh/base";
import type { SearchOptions } from "../../../src/lib/connection-search.ts";
import { t } from "../i18n.ts";
import { Icon } from "./Icon.tsx";
import { tip } from "./tip.tsx";

const modes = [
  { key: "caseSensitive", icon: "caseSensitive", label: "connections.caseSensitive" },
  { key: "wholeWord", icon: "wholeWord", label: "connections.wholeWord" },
  { key: "regex", icon: "regex", label: "connections.regex" },
] as const;

export function SearchField(props: {
  value: string;
  label: string;
  placeholder: string;
  class?: string;
  /** With `onOptions`, shows the match case, whole word and regular expression switches. */
  options?: SearchOptions;
  onOptions?: (options: SearchOptions) => void;
  /** The query cannot be read, such as an unfinished regular expression. */
  invalid?: boolean;
  /** A rule between the query and the switches, as the log page draws it. */
  divided?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <View
      class={`h-8 flex-row items-center gap-2 rounded-field border pl-2.5 pr-[5px] ${props.invalid ? "border-danger" : "border-border focus-within:border-primary"} ${props.class ?? ""}`}
    >
      <Icon name="search" class="size-4 shrink-0 tint-muted-foreground" />
      <Input
        value={props.value}
        placeholder={props.placeholder}
        accessibilityLabel={props.label}
        autoCorrect={false}
        autoCapitalize="none"
        onChange={event => props.onChange(event.value)}
        class="h-full min-w-0 flex-1 bg-transparent p-0 text-body text-foreground placeholder:text-muted-foreground"
      />
      <If when={props.value}>
        <Press
          accessibilityLabel={t("common.clearSearch")}
          onPress={() => props.onChange("")}
          class="size-6 items-center justify-center rounded-control enabled:hover:bg-hover"
        >
          <Icon name="close" class="size-3.5 tint-muted-foreground" />
        </Press>
      </If>
      <If when={props.options}>
        <View class={`flex-row items-center gap-px ${props.divided ? "border-l border-line pl-1" : ""}`}>
          <Each of={modes}>
            {mode => (
              <Press
                accessibilityLabel={t(mode().label)}
                accessibilityState={{ pressed: !!props.options?.[mode().key] }}
                tooltip={tip(t(mode().label))}
                onPress={() => props.onOptions?.({ ...props.options!, [mode().key]: !props.options![mode().key] })}
                class={`group h-[26px] w-[25px] items-center justify-center rounded-control ${props.options?.[mode().key] ? "bg-selected" : "enabled:hover:bg-hover"}`}
              >
                <Icon
                  name={mode().icon}
                  class={`size-4 ${props.options?.[mode().key] ? "tint-accent-text" : "tint-muted-foreground"}`}
                />
              </Press>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
