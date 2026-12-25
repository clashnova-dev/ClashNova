// lib/pages/per_app_page.dart: which apps go through the VPN (Android), and the public Wi-Fi preset.
import { computed, effect, Image, List, safeAreaInsets, signal, View, type JSX } from "nsh";
import { Icon } from "../components/Icon.tsx";
import { Label } from "../components/Label.tsx";
import { Page, TextButton } from "../components/Page.tsx";
import { Switch } from "../components/Switch.tsx";
import { TextField } from "../components/TextField.tsx";
import { Divider, Gap } from "../components/ui.tsx";
import { t } from "../i18n.ts";
import { nav } from "../nav.ts";
import {
  appIcon,
  installedApps,
  perAppMode,
  perAppPackages,
  publicWifi,
  setPerApp,
  type InstalledApp,
  type PerAppMode,
} from "../stores/perApp.ts";

export function PerAppPage() {
  const insets = safeAreaInsets();
  const mode = signal<PerAppMode>(perAppMode());
  const selected = signal<ReadonlySet<string>>(new Set(perAppPackages()));
  const wifi = signal(publicWifi());
  const system = signal(false);
  const apps = signal<InstalledApp[] | null>(null);
  const query = signal("");
  const saving = signal(false);
  // One icon request per package, so scrolling back never asks the host again.
  const icons = new Map<string, Promise<string | null>>();

  const load = async () => {
    const all = system();
    const list = await installedApps(all);
    // A slower full listing must not overwrite a newer launcher-only one.
    if (all !== system()) return;
    // Checked apps first, so the current selection is visible at a glance.
    const chosen = new Set(selected());
    const rank = (app: InstalledApp) => (chosen.has(app.package) ? 0 : 1);
    const label = (app: InstalledApp) => app.label.toLowerCase();
    list.sort((a, b) => rank(a) - rank(b) || (label(a) < label(b) ? -1 : label(a) > label(b) ? 1 : 0));
    apps.set(list);
  };
  void load();

  const icon = (packageName: string) => {
    let request = icons.get(packageName);
    if (!request) icons.set(packageName, (request = appIcon(packageName)));
    return request;
  };

  const shown = computed(() => {
    const list = apps() ?? [];
    const q = query().trim().toLowerCase();
    if (!q) return list;
    return list.filter(app => app.label.toLowerCase().includes(q) || app.package.includes(q));
  });

  const toggle = (packageName: string) => {
    const next = new Set(selected());
    if (!next.delete(packageName)) next.add(packageName);
    selected.set(next);
  };

  const save = async () => {
    if (saving()) return;
    saving.set(true);
    await setPerApp({ mode: mode(), packages: [...selected()].sort(), publicWifi: wifi() });
    nav.pop();
  };

  const header = () => (
    <View>
      <Card>
        <ModeRow label={t("settings.perAppBypass")} selected={mode() === "bypass"} onPress={() => mode.set("bypass")} />
        <CardDivider />
        <ModeRow label={t("settings.perAppInclude")} selected={mode() === "include"} onPress={() => mode.set("include")} />
      </Card>
      <Gap height={12} />
      <Card>
        <SwitchRow title={t("settings.perAppWifi")} value={wifi()} onChange={value => wifi.set(value)} />
        <CardDivider />
        <SwitchRow
          title={t("settings.perAppSystem")}
          value={system()}
          onChange={value => {
            system.set(value);
            apps.set(null);
            void load();
          }}
        />
      </Card>
      <If when={wifi()}>
        <View style={{ paddingTop: 8, paddingHorizontal: 6 }}>
          <Label class="text-fair" text={t("settings.perAppAlwaysOn")} size={12} />
        </View>
      </If>
      <Gap height={12} />
      <TextField
        value={query()}
        onChange={value => query.set(value)}
        label={t("settings.perAppSearch")}
        placeholder={t("settings.perAppSearch")}
        icon="search"
        iconSize={18}
      />
      <Gap height={12} />
      <View style={{ paddingLeft: 6, paddingBottom: 8 }}>
        <Label
          class="text-muted-foreground"
          text={t("settings.perAppCount", { n: selected().size })}
          size={13}
          weight="600"
        />
      </View>
    </View>
  );

  const empty = () => (
    <If
      when={apps() !== null}
      else={
        <Card>
          <Each of={[0, 1, 2, 3, 4, 5, 6, 7]}>
            {index => (
              <View>
                <If when={index() > 0}>
                  <CardDivider />
                </If>
                <SkeletonRow />
              </View>
            )}
          </Each>
        </Card>
      }
    >
      <View class="items-center" style={{ paddingVertical: 28 }}>
        <Label class="text-foreground" text={t("settings.perAppEmpty")} weight="600" />
        <Gap height={6} />
        <Label
          class="text-muted-foreground"
          text={t("settings.perAppEmptyHint")}
          size={13}
          style={{ textAlign: "center" }}
        />
      </View>
    </If>
  );

  return (
    <Page
      title={t("settings.perApp")}
      back
      actions={<TextButton label={t("common.save")} disabled={saving()} onPress={() => void save()} />}
    >
      <List
        each={shown()}
        keyExtractor={app => app.package}
        estimatedItemSize={59}
        header={header}
        empty={empty}
        contentStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 28 + insets().bottom }}
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
      >
        {(app, index) => (
          <AppRow
            app={app()}
            first={index() === 0}
            last={index() === shown().length - 1}
            checked={selected().has(app().package)}
            icon={icon}
            onPress={() => toggle(app().package)}
          />
        )}
      </List>
    </Page>
  );
}

/** Rows in one rounded card, separated by inset hairlines. */
function Card(props: { children: JSX.Element }) {
  return (
    <View class="overflow-hidden bg-card" style={{ borderRadius: 12 }}>
      {props.children}
    </View>
  );
}

function CardDivider() {
  return (
    <View style={{ paddingLeft: 60 }}>
      <Divider />
    </View>
  );
}

function ModeRow(props: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <View
      role="radio"
      accessibilityState={{ checked: props.selected }}
      onPress={() => props.onPress()}
      class="flex-row items-center active:bg-hover"
      style={{ padding: 14 }}
    >
      <Icon
        name={props.selected ? "circleCheck" : "circle"}
        size={20}
        class={props.selected ? "tint-primary" : "tint-muted-foreground"}
      />
      <Gap width={14} />
      <View class="flex-1">
        <Label
          class={props.selected ? "text-primary" : "text-foreground"}
          text={props.label}
          size={15}
          weight={props.selected ? "600" : "500"}
        />
      </View>
    </View>
  );
}

function SwitchRow(props: { title: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <View
      onPress={() => props.onChange(!props.value)}
      accessible={false}
      class="flex-row items-center active:bg-hover"
      style={{ paddingHorizontal: 14, paddingVertical: 10 }}
    >
      <View class="flex-1">
        <Label class="text-foreground" text={props.title} size={15} />
      </View>
      <Gap width={12} />
      <Switch value={props.value} label={props.title} onChange={value => props.onChange(value)} />
    </View>
  );
}

function AppRow(props: {
  app: InstalledApp;
  first: boolean;
  last: boolean;
  checked: boolean;
  icon: (packageName: string) => Promise<string | null>;
  onPress: () => void;
}) {
  // The list reuses rows, so the icon follows the package.
  const source = signal<string | null>(null);
  effect(() => {
    const packageName = props.app.package;
    source.set(null);
    void props.icon(packageName).then(url => {
      if (props.app.package === packageName) source.set(url);
    });
  });

  return (
    <View
      role="checkbox"
      accessibilityState={{ checked: props.checked }}
      onPress={() => props.onPress()}
      class="overflow-hidden bg-card active:bg-hover"
      style={{
        borderTopLeftRadius: props.first ? 12 : 0,
        borderTopRightRadius: props.first ? 12 : 0,
        borderBottomLeftRadius: props.last ? 12 : 0,
        borderBottomRightRadius: props.last ? 12 : 0,
      }}
    >
      <If when={!props.first}>
        <CardDivider />
      </If>
      <View class="flex-row items-center" style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
        <If
          when={source()}
          else={
            <View class="items-center justify-center bg-mobile-pill-bg" style={{ width: 36, height: 36, borderRadius: 8 }}>
              <Icon name="appWindow" size={18} class="tint-muted-foreground" />
            </View>
          }
        >
          <Image src={source()!} style={{ width: 36, height: 36, borderRadius: 8 }} fadeDuration={0} />
        </If>
        <Gap width={12} />
        <View class="flex-1">
          <Label class="truncate text-foreground" text={props.app.label} size={15} />
          <Gap height={2} />
          <Label class="truncate text-muted-foreground" text={props.app.package} size={12} />
        </View>
        <Gap width={12} />
        <Icon
          name={props.checked ? "squareCheck" : "square"}
          size={22}
          class={props.checked ? "tint-primary" : "tint-border"}
        />
      </View>
    </View>
  );
}

function SkeletonRow() {
  return (
    <View class="flex-row items-center" style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
      <View class="bg-line" style={{ width: 36, height: 36, borderRadius: 8 }} />
      <Gap width={12} />
      <View class="flex-1 bg-line" style={{ height: 14, borderRadius: 4 }} />
      <Gap width={80} />
    </View>
  );
}
