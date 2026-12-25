// Material 3's outlined field as the app themes it: an 8 radius, the selected border when focused,
// and, with `floating`, a label that moves onto the border.
import { signal, Text, View, type JSX } from "nsh";
import { Input } from "nsh/base";
import { Icon, type IconName } from "./Icon.tsx";
import { Label, textStyle } from "./Label.tsx";

export function TextField(props: {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  keyboardType?: "default" | "numeric" | "url" | "number-pad";
  autoFocus?: boolean;
  error?: string;
  label: string;
  /** Shows `label` in the field; it moves up while the field is focused or filled. */
  floating?: boolean;
  icon?: IconName;
  iconSize?: number;
  suffix?: JSX.Element;
  /** Lets long text wrap to a second line. */
  multiline?: boolean;
  /** 44 high instead of 56, as Flutter's `isDense` search field. */
  dense?: boolean;
  /** A compact form field: 12 from the edges, a semibold value and a muted hint. */
  form?: boolean;
}) {
  const focused = signal(false);
  const lines = signal(1);
  const raised = () => focused() || props.value !== "";
  // A floating field shows its placeholder only while focused.
  const hint = () => (props.value === "" && (!props.floating || focused()) ? props.placeholder : undefined);
  // The text starts after a 48 wide icon and its gap, or 16 from the edge (12 in a form).
  const start = () => (props.icon ? 52 : props.form ? 12 : 16);
  const border = () => (focused() ? 1.5 : 1);
  return (
    <View>
      <View
        class={`flex-row items-center bg-mobile-popover ${focused() ? "border-selected-border" : props.error ? "border-destructive" : "border-border"}`}
        style={{
          minHeight: (props.dense || props.form ? 44 : 56) + (lines() - 1) * 24,
          borderRadius: 8,
          borderWidth: border(),
          // The content stays where it is as the border thickens.
          padding: 1.5 - border(),
        }}
      >
        <If when={props.icon} else={<View style={{ width: start() - 1.5 }} />}>
          <View class="items-center justify-center" style={{ width: 45, marginRight: 5.5 }}>
            <Icon name={props.icon!} size={props.iconSize ?? (props.dense ? 18 : 20)} class="tint-muted-foreground" />
          </View>
        </If>
        <View class="flex-1">
          <Input
            value={props.value}
            keyboardType={props.keyboardType}
            returnKeyType="done"
            autoFocus={props.autoFocus}
            // On, as Flutter's TextField has it: the suggestion bar it brings also sets the
            // keyboard's height, which centers the dialog above it.
            autoCorrect
            autoCapitalize="none"
            multiline={props.multiline}
            submitBehavior="blurAndSubmit"
            accessibilityLabel={props.label}
            onChange={event => props.onChange(event.value)}
            onFocus={() => focused.set(true)}
            onBlur={() => focused.set(false)}
            onSubmit={() => props.onSubmit?.()}
            onContentSizeChange={event => {
              if (props.multiline) lines.set(event.size.height > 36 ? 2 : 1);
            }}
            class={`caret-primary ${props.form ? "text-strong" : "text-foreground"}`}
            // The native field takes no letter spacing on iOS, so typed text sits a little tighter
            // than in Flutter.
            style={{
              ...textStyle(16, props.form ? "600" : "400", { height: null, spacing: 0.5 }),
              ...(props.multiline ? { height: lines() * 24, padding: 0, lineHeight: 24 } : {}),
            }}
          />
          {/* Drawn here: the native placeholder takes no letter spacing and gets SF's tracking. */}
          <If when={hint()}>
            <View
              class="absolute justify-center"
              accessibilityElementsHidden
              style={{
                pointerEvents: "none",
                left: props.dense ? 1 / 3 : 0,
                right: 0,
                top: props.dense ? 1 / 3 : 2 / 3,
                bottom: props.dense ? -1 / 3 : -2 / 3,
              }}
            >
              <Label
                class={props.form ? "text-muted-foreground" : "text-field-label"}
                text={hint()!}
                size={16}
                weight={props.form ? "500" : "400"}
                spacing={0.5}
                height={null}
              />
            </View>
          </If>
        </View>
        <If when={props.suffix} else={<View style={{ width: start() === 52 ? 14.5 : start() - 1.5 }} />}>
          {/* The 48 high button covers the border and padding, so it does not make the field taller. */}
          <View style={{ marginRight: -1.5, marginVertical: -1.5 }}>{props.suffix}</View>
        </If>
      </View>
      <If when={props.floating}>
        <View
          class="absolute bg-mobile-popover"
          style={{
            pointerEvents: "none",
            left: start() - 16 / 3,
            top: 16,
            paddingHorizontal: 16 / 3,
            // 12pt on the border, 16pt in the field.
            transformOrigin: "left center",
            transform: raised()
              ? [{ translateX: 12 - (start() - 16 / 3) }, { translateY: -27.4 }, { scale: 0.75 }]
              : [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }],
            transitionProperty: "transform",
            transitionDuration: 167,
          }}
        >
          <Label
            class={focused() ? "text-primary" : "text-field-label"}
            text={props.label}
            size={16}
            height={1.5}
            spacing={0.5}
          />
        </View>
      </If>
      <If when={props.error}>
        <Text class="text-destructive" style={{ ...textStyle(12), paddingHorizontal: 16, paddingTop: 4 }}>
          {props.error}
        </Text>
      </If>
    </View>
  );
}
