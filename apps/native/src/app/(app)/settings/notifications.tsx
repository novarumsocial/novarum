// Port of the "notifications" tab of apps/frontend/src/lib/components/settings-dialog.svelte
import { useState } from 'react';
import { SettingsGroup, SettingsPage } from '@/components/settings-group';
import { SettingsRow, SettingsSwitchRow } from '@/components/settings-row';
import { Slider } from '@/components/ui/slider';
import { Text } from '@/components/ui/text';
import { useT } from '@/lib/i18n';
import { notificationSettings } from '@/lib/notification-settings';
import {
  getNotificationPermission,
  notificationSound,
  notificationsSupported,
  requestNotificationPermission,
  sendNotification,
} from '@/lib/notifications';
import { disablePush, enablePush, pushAvailable } from '@/lib/push';
import { useSettings } from '@/lib/settings';

export default function Notifications() {
  const t = useT();
  const pushNotifications = useSettings((s) => s.pushNotifications);
  const messagePreview = useSettings((s) => s.messagePreview);
  const mentionSound = useSettings((s) => s.mentionSound);
  const notificationVolume = useSettings((s) => s.notificationVolume);
  const update = useSettings((s) => s.update);
  const [pushError, setPushError] = useState<string | null>(null);

  async function setPushNotifications(enabled: boolean) {
    setPushError(null);
    if (!enabled) {
      update({ pushNotifications: false });
      void disablePush();
      void notificationSettings().savePreferences({ push: false });
      return;
    }

    const canShow = notificationsSupported();
    if (!canShow && !pushAvailable()) {
      update({ pushNotifications: false });
      return;
    }

    const permission = await getNotificationPermission();
    const granted =
      !canShow || permission === 'granted' || (await requestNotificationPermission()) === 'granted';
    if (!granted) {
      setPushError(t('settings.notifications.systemOff'));
      update({ pushNotifications: false });
      return;
    }

    try {
      await enablePush();
    } catch (error) {
      setPushError(error instanceof Error ? error.message : t('settings.notifications.setupError'));
      update({ pushNotifications: false });
      return;
    }

    update({ pushNotifications: true });
    void notificationSettings().savePreferences({ push: true });
    if (canShow) void sendNotification({ title: t('settings.notifications.enabled') });
  }

  // the server decides what a push contains, so it needs to know about this one too
  function setMessagePreview(enabled: boolean) {
    update({ messagePreview: enabled });
    void notificationSettings().savePreferences({ messagePreview: enabled });
  }

  return (
    <SettingsPage description={t('settings.notifications.description')}>
      <SettingsGroup title={t('settings.notifications.alerts')}>
        <SettingsSwitchRow
          title={t('settings.notifications.pushNotifications')}
          description={t('settings.notifications.pushNotificationsDescription')}
          value={pushNotifications}
          onValueChange={setPushNotifications}
        />
        <SettingsSwitchRow
          title={t('settings.notifications.messagePreview')}
          description={t('settings.notifications.messagePreviewDescription')}
          value={messagePreview}
          onValueChange={setMessagePreview}
        />
        {pushError ? (
          <Text className="px-4 py-2 text-xs text-destructive" accessibilityLiveRegion="polite">
            {pushError}
          </Text>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title={t('settings.notifications.sound')}>
        <SettingsSwitchRow
          title={t('settings.notifications.mentionSound')}
          description={t('settings.notifications.mentionSoundDescription')}
          value={mentionSound}
          onValueChange={(value) => update({ mentionSound: value })}
        />
        <SettingsRow title={t('settings.notifications.volume')} stacked>
          <Slider
            value={notificationVolume}
            onCommit={(value) => {
              update({ notificationVolume: value });
              notificationSound();
            }}
          />
        </SettingsRow>
      </SettingsGroup>
    </SettingsPage>
  );
}
