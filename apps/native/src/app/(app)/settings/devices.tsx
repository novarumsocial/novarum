// Port of apps/frontend/src/lib/components/settings-devices.svelte (the "devices" tab of settings-dialog.svelte)
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { RefreshCw, Smartphone } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import Animated, { FadeOut, LinearTransition } from 'react-native-reanimated';
import { SettingsGroup, SettingsPage } from '@/components/settings-group';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { anchor } from '@/lib/anchor';
import { formatDate } from '@/lib/format-date';
import { useT } from '@/lib/i18n';
import { disablePush } from '@/lib/push';
import { settings, useSettings } from '@/lib/settings';
import { cn } from '@/lib/utils';

type Device = {
  id: string;
  kind: 'WEBPUSH' | 'UNIFIEDPUSH' | 'APNS';
  name?: string | null;
  createdAt: string;
  current: boolean;
};

function addedLabel(createdAt: string, t: ReturnType<typeof useT>) {
  const date = formatDate(new Date(createdAt));
  return t('settings.devices.added', {
    date: date === 'Today' || date === 'Yesterday' ? date.toLowerCase() : date,
  });
}

// phones that subscribed before the app sent names, or to an older homeserver, have none
const deviceName = (device: Device, t: ReturnType<typeof useT>) =>
  device.name ??
  t(device.kind === 'APNS' ? 'settings.devices.iphone' : 'settings.devices.androidPhone');

export default function Devices() {
  const t = useT();
  const circleIcons = useSettings((s) => s.circleIcons);
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const confirmTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = async () => {
    setLoading(true);
    setLoadError(false);
    const result = await anchor()
      .client.notifications.subscriptions.get()
      .catch(() => null);
    if (result?.data) setDevices(result.data.subscriptions);
    else setLoadError(true);
    setLoading(false);
  };

  useEffect(() => {
    void load();
    return () => clearTimeout(confirmTimer.current);
  }, []);

  const remove = async (device: Device) => {
    setRemoveError(null);
    clearTimeout(confirmTimer.current);
    if (confirmingId !== device.id) {
      void Haptics.selectionAsync();
      setConfirmingId(device.id);
      confirmTimer.current = setTimeout(() => setConfirmingId(null), 4000);
      return;
    }

    setConfirmingId(null);
    setRemovingId(device.id);
    const drop = () => setDevices((list) => list.filter((item) => item.id !== device.id));
    // this app would register itself again on its next start, so it stops asking for pushes too
    if (device.current) {
      settings().update({ pushNotifications: false });
      await disablePush();
      drop();
    } else {
      const result = await anchor()
        .client.notifications.subscriptions({ id: device.id })
        .delete()
        .catch(() => null);
      if (result?.data || result?.status === 404) drop();
      else setRemoveError(t('settings.devices.removeError', { name: deviceName(device, t) }));
    }
    setRemovingId(null);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const phones = devices.filter((device) => device.kind !== 'WEBPUSH');

  return (
    <SettingsPage description={t('settings.devices.description')}>
      <SettingsGroup
        title={t('settings.devices.pushTitle')}
        description={t('settings.devices.pushDescription')}
      >
        {loading ? (
          <View className="flex-row items-center gap-2 px-4 py-6">
            <Spinner />
            <Text className="text-sm text-muted-foreground">{t('settings.devices.loading')}</Text>
          </View>
        ) : loadError ? (
          <View className="gap-3 px-4 py-4">
            <Text className="text-sm text-muted-foreground">{t('settings.devices.loadError')}</Text>
            <Button
              variant="outline"
              size="sm"
              className="flex-row gap-2 self-start"
              onPress={load}
            >
              <Icon as={RefreshCw} size={14} />
              <Text>{t('common.retry')}</Text>
            </Button>
          </View>
        ) : phones.length === 0 ? (
          <View className="flex-row items-start gap-3 px-4 py-3.5">
            <View
              className={cn(
                'size-9 items-center justify-center border border-dashed border-muted-foreground/30',
                circleIcons && 'rounded-full'
              )}
            >
              <Icon as={Smartphone} size={16} className="text-muted-foreground" />
            </View>
            <View className="min-w-0 flex-1">
              <Text className="text-sm font-medium">{t('settings.devices.noPhones')}</Text>
              <Text className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                {t('settings.devices.noPhonesHintNative')}
              </Text>
              <Button
                variant="outline"
                size="sm"
                className="mt-3 self-start"
                onPress={() => router.push('/settings/notifications')}
              >
                <Text>{t('settings.devices.notificationSettings')}</Text>
              </Button>
            </View>
          </View>
        ) : (
          phones.map((device) => {
            const confirming = confirmingId === device.id;
            const removing = removingId === device.id;
            return (
              <Animated.View
                key={device.id}
                exiting={FadeOut.duration(160)}
                layout={LinearTransition.duration(160)}
                className="flex-row items-center gap-3 px-4 py-3.5"
              >
                <View
                  className={cn(
                    'size-9 items-center justify-center bg-muted',
                    circleIcons && 'rounded-full'
                  )}
                >
                  <Icon as={Smartphone} size={16} className="text-muted-foreground" />
                </View>
                <View className="min-w-0 flex-1">
                  <View className="flex-row items-center gap-2">
                    <Text className="shrink text-sm font-medium" numberOfLines={1}>
                      {deviceName(device, t)}
                    </Text>
                    {device.current && (
                      <View className="bg-primary/30 px-1.5 py-0.5">
                        <Text className="text-[11px] font-medium text-foreground">
                          {t('settings.devices.thisDevice')}
                        </Text>
                      </View>
                    )}
                  </View>
                  <Text
                    className={cn(
                      'mt-0.5 text-xs',
                      confirming ? 'text-destructive' : 'text-muted-foreground'
                    )}
                  >
                    {confirming
                      ? device.current
                        ? t('settings.devices.confirmRemoveCurrentNative')
                        : t('settings.devices.confirmRemoveOtherNative')
                      : addedLabel(device.createdAt, t)}
                  </Text>
                </View>
                <Button
                  variant={confirming ? 'destructive' : 'ghost'}
                  size="sm"
                  disabled={removing}
                  accessibilityLabel={
                    confirming
                      ? t('settings.devices.confirmRemoveLabel', { name: deviceName(device, t) })
                      : t('settings.devices.removeLabel', { name: deviceName(device, t) })
                  }
                  onPress={() => void remove(device)}
                >
                  {removing ? (
                    <Spinner />
                  ) : (
                    <Text>
                      {confirming ? t('settings.devices.confirmRemove') : t('common.remove')}
                    </Text>
                  )}
                </Button>
              </Animated.View>
            );
          })
        )}
      </SettingsGroup>
      {removeError ? <Text className="text-xs text-destructive">{removeError}</Text> : null}
    </SettingsPage>
  );
}
