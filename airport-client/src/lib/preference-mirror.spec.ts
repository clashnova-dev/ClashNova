import { expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { mirrorPreferences } from "./preference-mirror";
import { parsePreferences, type Preferences } from "./preferences";

it("copies the preferences at once and after a change inside them, past a failed write", async () => {
  const nodes = ref<Record<string, string>>({});
  const theme = ref<Preferences["theme"]>("system");
  const written: Preferences[] = [];
  const save = vi.fn(async (value: Preferences) => {
    if (written.length === 0) {
      written.push(value);
      throw new Error("disk full");
    }
    written.push(structuredClone(parsePreferences(JSON.stringify(value))!));
  });
  const stop = mirrorPreferences(
    () => ({ ...parsePreferences('{"version":1}')!, theme: theme.value, selectedNodes: nodes.value }),
    save
  );
  await vi.waitFor(() => expect(written).toHaveLength(1));
  nodes.value.office = "Tokyo";
  await nextTick();
  await vi.waitFor(() => expect(written).toHaveLength(2));
  expect(written[1].selectedNodes).toEqual({ office: "Tokyo" });
  theme.value = "dark";
  await nextTick();
  await vi.waitFor(() => expect(written).toHaveLength(3));
  expect(written[2].theme).toBe("dark");
  stop();
  theme.value = "light";
  await nextTick();
  expect(save).toHaveBeenCalledTimes(3);
});
