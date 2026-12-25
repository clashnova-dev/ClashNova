// lib/pages/help_page.dart: the questions by topic; their text is in the i18n tables.
import { LayoutAnimation, safeAreaInsets, Scroll, signal, View } from "nsh";
import { Icon } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { Page } from "../components/Page.tsx";
import { Divider, Gap } from "../components/ui.tsx";
import { t } from "../i18n.ts";

const groups: [category: string, questions: string[]][] = [
  ["help.cat.subs", ["start", "formats", "noNodes", "latency"]],
  ["help.cat.conn", ["modes", "chain", "ios", "noNet"]],
  ["help.cat.privacy", ["privacy"]],
];

export function HelpPage() {
  const insets = safeAreaInsets();
  return (
    <Page title={t("help.title")} back>
      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 28 + insets().bottom }}>
          <Each of={groups}>
            {group => (
              <View>
                <View style={{ paddingLeft: 6, paddingTop: 10, paddingBottom: 8 }}>
                  <Label class="text-muted-foreground" text={t(group()[0])} size={13} weight="600" />
                </View>
                <Each of={group()[1]}>
                  {(key, index) => (
                    <View>
                      <If when={index() > 0}>
                        <Divider />
                      </If>
                      <Question question={t(`help.q.${key()}`)} answer={t(`help.a.${key()}`)} />
                    </View>
                  )}
                </Each>
              </View>
            )}
          </Each>
        </View>
      </Scroll>
    </Page>
  );
}

function Question(props: { question: string; answer: string }) {
  const open = signal(false);
  const toggle = () => {
    LayoutAnimation.configureNext(LayoutAnimation.create(150, "easeInEaseOut", "opacity"));
    open.set(!open());
  };
  return (
    <View
      role="button"
      accessibilityState={{ expanded: open() }}
      onPress={toggle}
      class="active:bg-hover"
      style={{ padding: 14 }}
    >
      <View class="flex-row items-center">
        <View class="flex-1">
          <Label class="text-foreground" text={props.question} size={15} weight="600" />
        </View>
        <Gap width={10} />
        <View
          style={{
            transform: [{ rotate: open() ? "90deg" : "0deg" }],
            transitionProperty: "transform",
            transitionDuration: 150,
          }}
        >
          <Icon name="chevronRight" size={20} class="tint-muted-foreground" />
        </View>
      </View>
      <If when={open()}>
        <View style={{ paddingTop: 10 }}>
          <Label class="text-muted-foreground" text={props.answer} size={13} height={1.6} />
        </View>
      </If>
    </View>
  );
}
