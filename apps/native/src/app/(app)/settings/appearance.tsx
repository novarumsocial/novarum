// Port of the "appearance" tab of apps/frontend/src/lib/components/settings-dialog.svelte
// (Custom CSS is web-only; "Compact mode" is a disabled stub on the web, so it is hidden.) Native additions:
// "Match system" follows the phone's theme, "Use system color" follows Android's Material You accent, and "Show
// member list" only shows where there is room for the member column (on phones members open as their own screen).
import { useWindowDimensions } from 'react-native';
import { AccentPicker } from '@/components/accent-picker';
import { SettingsGroup, SettingsPage } from '@/components/settings-group';
import { SettingsRow, SettingsSwitchRow } from '@/components/settings-row';
import { useT } from '@/lib/i18n';
import { useSettings } from '@/lib/settings';
import { useSystemAccent } from '@/lib/theme';

export default function Appearance() {
  const t = useT();
  const darkMode = useSettings((s) => s.darkMode);
  const followSystemTheme = useSettings((s) => s.followSystemTheme);
  const circleIcons = useSettings((s) => s.circleIcons);
  const keepSquaredGuildIcons = useSettings((s) => s.keepSquaredGuildIcons);
  const showMemberList = useSettings((s) => s.showMemberList);
  const developerMode = useSettings((s) => s.developerMode);
  const update = useSettings((s) => s.update);
  const systemAccent = useSystemAccent();
  const { width } = useWindowDimensions();

  return (
    <SettingsPage description={t('settings.appearance.description')}>
      <SettingsGroup title={t('settings.appearance.theme')}>
        <SettingsSwitchRow
          title={t('settings.appearance.matchSystem')}
          description={t('settings.appearance.matchSystemDescription')}
          value={followSystemTheme}
          onValueChange={(value) => update({ followSystemTheme: value })}
        />
        <SettingsSwitchRow
          title={t('settings.appearance.darkMode')}
          description={t('settings.appearance.darkModeDescription')}
          value={darkMode}
          disabled={followSystemTheme}
          onValueChange={(value) => update({ darkMode: value })}
        />
        {systemAccent.available && (
          <SettingsSwitchRow
            title={t('settings.appearance.systemAccent')}
            description={t('settings.appearance.systemAccentDescription')}
            value={systemAccent.hue !== null}
            onValueChange={(value) => update({ systemAccent: value })}
          />
        )}
        {systemAccent.hue === null && (
          <SettingsRow
            title={t('settings.appearance.accentColor')}
            description={t('settings.appearance.accentColorDescription')}
            stacked
          >
            <AccentPicker />
          </SettingsRow>
        )}
        <SettingsSwitchRow
          title={t('settings.appearance.roundIcons')}
          description={t('settings.appearance.fullCirclesDescription')}
          value={circleIcons}
          onValueChange={(value) => update({ circleIcons: value })}
        />
        {circleIcons && (
          <SettingsSwitchRow
            title={t('settings.appearance.keepSquaredGuildIcons')}
            description={t('settings.appearance.keepSquaredGuildIconsDescription')}
            value={keepSquaredGuildIcons}
            onValueChange={(value) => update({ keepSquaredGuildIcons: value })}
          />
        )}
      </SettingsGroup>

      {width >= 1024 && (
        <SettingsGroup title={t('settings.appearance.layout')}>
          <SettingsSwitchRow
            title={t('settings.appearance.showMemberList')}
            description={t('settings.appearance.showMemberListDescription')}
            value={showMemberList}
            onValueChange={(value) => update({ showMemberList: value })}
          />
        </SettingsGroup>
      )}

      <SettingsGroup title={t('settings.appearance.advanced')}>
        <SettingsSwitchRow
          title={t('settings.appearance.developerMode')}
          description={t('settings.appearance.developerModeDescription')}
          value={developerMode}
          onValueChange={(value) => update({ developerMode: value })}
        />
      </SettingsGroup>
    </SettingsPage>
  );
}
