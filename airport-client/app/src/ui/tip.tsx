// A hover hint, standing in for the `title` attributes of the Vue shell.
import { Text } from "nsh";
import { Tooltip } from "nsh/base";

export function tip(text: string | undefined) {
  if (!text) return undefined;
  return (
    <Tooltip
      placement="bottom"
      offset={6}
      margin={8}
      class="max-w-[280px] rounded-field bg-foreground px-[11px] py-2 shadow-popover dark:shadow-popover-dark"
    >
      <Text class="text-body leading-[1.55] text-background">{text}</Text>
    </Tooltip>
  );
}
