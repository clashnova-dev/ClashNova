// pages/help/index.vue: searchable articles by topic, reached from the settings page.
import { computed, linkedSignal, Text, View } from "nsh";
import { Button as Press, Input } from "nsh/base";
import { desktopHelp } from "../../../src/pages/help/help-content.ts";
import { locale, t } from "../i18n.ts";
import { openTab } from "../stores/navigation.ts";
import { Icon } from "../ui/Icon.tsx";

type Article = { id: string; category: string; title: string; body: string };

export function Help() {
  // Both reset with the language: the topics are words of it.
  const query = linkedSignal(() => (locale(), ""));
  const category = linkedSignal(() => (locale(), "all"));
  const articles = computed<Article[]>(() =>
    desktopHelp.map(item =>
      locale() === "en"
        ? { id: item.id, category: item.categoryEn, title: item.titleEn, body: item.bodyEn }
        : { id: item.id, category: item.category, title: item.title, body: item.body }
    )
  );
  const topics = computed(() => ["all", ...new Set(articles().map(item => item.category))]);
  const filtered = computed(() => {
    const text = query().trim().toLocaleLowerCase();
    return articles().filter(
      item =>
        (category() === "all" || category() === item.category) &&
        `${item.title} ${item.body}`.toLocaleLowerCase().includes(text)
    );
  });
  return (
    <View>
      <Press
        accessibilityLabel={t("help.backToSettings")}
        onPress={() => openTab("settings")}
        class="mb-6 h-8 flex-row items-center justify-center gap-2 rounded-field bg-background hover:bg-hover focus-visible:outline-3 focus-visible:outline-ring"
      >
        <Icon name="arrowLeft" class="size-4 tint-accent-text" />
        <Text class="text-body text-accent-text">{t("help.backToSettings")}</Text>
      </Press>
      <View class="max-w-[560px] gap-2">
        <Text class="text-body font-semibold text-foreground">{t("help.search")}</Text>
        <Input
          value={query()}
          accessibilityLabel={t("help.search")}
          placeholder={t("help.searchPlaceholder")}
          autoCorrect={false}
          autoCapitalize="none"
          onChange={event => query.set(event.value)}
          class="h-8 rounded-field border border-border bg-background px-3 text-body text-foreground focus:border-selected-border placeholder:text-muted-foreground"
        />
      </View>
      <View role="group" accessibilityLabel={t("help.topics")} class="mt-[18px] flex-row flex-wrap gap-2">
        <Each of={topics()} key={(topic: string) => topic}>
          {topic => (
            <Press
              accessibilityLabel={topic() === "all" ? t("help.all") : topic()}
              accessibilityState={{ pressed: category() === topic() }}
              onPress={() => category.set(topic())}
              class={`h-8 justify-center rounded-field border px-3 focus-visible:outline-3 focus-visible:outline-ring ${category() === topic() ? "border-accent-text bg-selected" : "border-border bg-background hover:bg-hover"}`}
            >
              <Text class={`text-body ${category() === topic() ? "text-accent-text" : "text-strong"}`}>
                {topic() === "all" ? t("help.all") : topic()}
              </Text>
            </Press>
          )}
        </Each>
      </View>
      <Text role="status" class="my-[18px] text-body text-muted-foreground">
        {filtered().length === 1 ? t("help.countOne") : t("help.count", { count: filtered().length })}
      </Text>
      <If when={!filtered().length}>
        <Text class="text-body text-foreground">{t("help.empty")}</Text>
      </If>
      <Each of={filtered()} key={(item: Article) => item.id}>
        {article => <ArticleRow article={article()} />}
      </Each>
    </View>
  );
}

/** A `<details>`: the title, and the text once opened. */
function ArticleRow(props: { article: Article }) {
  const open = linkedSignal(() => (props.article.id, false));
  return (
    <View class="border-t border-line pb-1">
      <Press
        accessibilityLabel={props.article.title}
        accessibilityState={{ expanded: open() }}
        onPress={() => open.set(!open())}
        class="flex-row items-center gap-1 px-0.5 py-[18px] focus-visible:outline-2 focus-visible:outline-accent-text"
      >
        <Icon name="disclosure" class={`size-[9px] tint-foreground ${open() ? "rotate-90" : ""}`} />
        <Text class="min-w-0 flex-1 text-body font-semibold text-foreground">{props.article.title}</Text>
      </Press>
      <If when={open()}>
        <View class="max-w-[560px]">
          <Each of={props.article.body.split("\n")}>
            {paragraph => <Text class="mb-[18px] text-body leading-[1.85] text-foreground">{paragraph()}</Text>}
          </Each>
        </View>
      </If>
    </View>
  );
}
