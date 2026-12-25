// lib/pages/app_update_page.dart (Android).
import { safeAreaInsets, Scroll, signal, View } from "nsh";
import { Label } from "../components/Label.tsx";
import { Page } from "../components/Page.tsx";
import { Switch } from "../components/Switch.tsx";
import { FilledButton, Gap, OutlinedButton } from "../components/ui.tsx";
import { appVersion } from "../env.ts";
import { errorText } from "../errors.ts";
import { t } from "../i18n.ts";
import {
  availableUpdate,
  checkForUpdate,
  installUpdate,
  setUpdateAutomatic,
  setUpdateViaProxy,
  updateAutomatic,
  updateViaProxy,
} from "../stores/appUpdate.ts";

export function AppUpdatePage() {
  const insets = safeAreaInsets();
  const checking = signal(false);
  const downloading = signal(false);
  const progress = signal<number | null>(null);
  const status = signal<string | null>(null);

  const check = async () => {
    if (checking()) return;
    checking.set(true);
    status.set(null);
    try {
      const offer = await checkForUpdate();
      status.set(
        offer ? t("settings.updateAvailable", { version: offer.version }) : t("settings.updateNone")
      );
    } catch (error) {
      status.set(errorText(error));
    } finally {
      checking.set(false);
    }
  };
  if (updateAutomatic()) void check();

  const download = async () => {
    const offer = availableUpdate();
    if (!offer || downloading()) return;
    downloading.set(true);
    progress.set(null);
    status.set(null);
    try {
      await installUpdate(offer, fraction => progress.set(fraction));
    } catch (error) {
      status.set(errorText(error));
    } finally {
      downloading.set(false);
    }
  };

  const percent = () => {
    const fraction = progress();
    return fraction === null ? "…" : `${Math.round(fraction * 100)}%`;
  };

  return (
    <Page title={t("settings.update")} back>
      <Scroll class="flex-1">
        <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 28 + insets().bottom }}>
          <Label class="text-foreground" text={t("settings.updateCurrent", { version: appVersion })} size={15} />
          <Gap height={8} />
          <SwitchRow title={t("settings.updateAutomatic")} value={updateAutomatic()} onChange={setUpdateAutomatic} />
          <SwitchRow title={t("settings.updateViaProxy")} value={updateViaProxy()} onChange={setUpdateViaProxy} />
          <If when={downloading()}>
            <Gap height={16} />
            <ProgressBar value={progress()} />
            <Gap height={6} />
            <Label
              class="text-muted-foreground"
              text={t("settings.updateDownloading", { percent: percent() })}
              size={12}
            />
          </If>
          <If when={status()}>
            <Gap height={12} />
            <Label class="text-foreground" text={status()!} size={14} />
          </If>
          <Gap height={16} />
          <OutlinedButton
            label={t("settings.updateCheck")}
            disabled={checking() || downloading()}
            onPress={() => void check()}
          />
          <If when={availableUpdate()}>
            <Gap height={8} />
            <FilledButton label={t("settings.updateDownload")} disabled={downloading()} onPress={() => void download()} />
          </If>
        </View>
      </Scroll>
    </Page>
  );
}

/** `SwitchListTile` without content padding. */
function SwitchRow(props: { title: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <View
      accessible={false}
      onPress={() => props.onChange(!props.value)}
      class="flex-row items-center active:bg-hover"
      style={{ minHeight: 56 }}
    >
      <View class="flex-1">
        <Label class="text-foreground" text={props.title} size={15} />
      </View>
      <Gap width={16} />
      <Switch full value={props.value} label={props.title} onChange={value => props.onChange(value)} />
    </View>
  );
}

/** Material 3's LinearProgressIndicator: 4 high; an unknown size shows a partial bar. */
function ProgressBar(props: { value: number | null }) {
  return (
    <View class="overflow-hidden bg-progress-track" style={{ height: 4 }}>
      <View class="bg-primary" style={{ height: 4, width: `${Math.round((props.value ?? 0.3) * 100)}%` }} />
    </View>
  );
}
