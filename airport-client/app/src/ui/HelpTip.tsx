// The "?" after a label that explains it on hover or keyboard focus (components/ui/HelpTip.vue).
import { Text } from "nsh";
import { Button, Tooltip } from "nsh/base";
import { Icon } from "./Icon.tsx";

export function HelpTip(props: { text: string }) {
  return (
    <Button
      accessibilityLabel={props.text}
      onPress={() => {}}
      class="group ml-1.5 size-5 items-center justify-center rounded-full"
      tooltip={
        <Tooltip
          delay={0}
          placement="bottom"
          offset={6}
          margin={8}
          class="max-w-[280px] rounded-field bg-foreground px-[11px] py-2 shadow-popover dark:shadow-popover-dark"
        >
          <Text class="text-body leading-[1.55] text-background">{props.text}</Text>
        </Tooltip>
      }
    >
      <Icon name="help" class="size-[15px] tint-muted-foreground group-hover:tint-accent-text" />
    </Button>
  );
}
