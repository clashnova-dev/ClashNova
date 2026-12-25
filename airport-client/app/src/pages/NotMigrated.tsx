// Stands in for the pages that are not rebuilt yet, so the sidebar matches the Vue shell without
// pretending they work.
import { Text, View } from "nsh";
import { t } from "../i18n.ts";

export function NotMigrated() {
  return (
    <View class="gap-4">
      <Text class="py-5 text-body text-muted-foreground">{t("nsh.notMigrated")}</Text>
    </View>
  );
}
