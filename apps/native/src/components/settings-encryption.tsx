// Port of apps/frontend/src/lib/components/settings-encryption.svelte
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { SettingsGroup } from '@/components/settings-group';
import { SettingsMove } from '@/components/settings-move';
import { SettingsRow, SettingsSwitchRow } from '@/components/settings-row';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { chat } from '@/lib/chat-state';
import { useE2ee } from '@/lib/e2ee';
import { useT } from '@/lib/i18n';
import { getErrorMessage } from '@/lib/session';
import { toast } from '@/lib/toast';

export function SettingsEncryption() {
  const t = useT();
  const { client, status, recoveryKey, deniable } = useE2ee();
  const [shown, setShown] = useState(false);
  const [entered, setEntered] = useState('');
  const [error, setError] = useState('');

  function unlock() {
    if (!client.unlock(entered)) return setError(t('encryption.settings.wrongKey'));
    setError('');
    setEntered('');
    void chat().recoverRealtimeState();
  }

  async function reset() {
    try {
      await client.reset();
      setError('');
      void chat().recoverRealtimeState();
    } catch (cause) {
      setError(getErrorMessage(cause, t('encryption.settings.resetFailed')));
    }
  }

  // the web asks twice with the same button; a phone asks with an alert
  const confirmReset = () =>
    Alert.alert(t('encryption.settings.resetTitle'), t('encryption.settings.resetMessage'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('encryption.settings.reset'), style: 'destructive', onPress: () => void reset() },
    ]);

  return (
    <View className="gap-2">
      <SettingsGroup
        title={t('encryption.settings.title')}
        description={t('encryption.settings.description')}
      >
        {status === 'locked' && (
          <SettingsRow
            title={t('encryption.settings.recoveryKey')}
            description={t('encryption.settings.locked')}
            stacked
          >
            <View className="flex-row gap-2">
              <Input
                value={entered}
                onChangeText={setEntered}
                accessibilityLabel={t('encryption.settings.recoveryKey')}
                placeholder="XXXX-XXXX-XXXX-…"
                autoCapitalize="characters"
                autoCorrect={false}
                autoComplete="off"
                onSubmitEditing={unlock}
                className="flex-1 font-mono"
              />
              <Button disabled={!entered.trim()} onPress={unlock}>
                <Text>{t('encryption.settings.unlock')}</Text>
              </Button>
            </View>
          </SettingsRow>
        )}
        {status === 'ready' && (
          <SettingsRow
            title={t('encryption.settings.recoveryKey')}
            description={t('encryption.settings.recoveryKeyInfo')}
            stacked={shown}
          >
            {shown ? (
              <View className="gap-2">
                <Text
                  selectable
                  className="border border-border bg-background p-3 font-mono text-sm"
                >
                  {recoveryKey}
                </Text>
                <View className="flex-row gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={() => {
                      void Clipboard.setStringAsync(recoveryKey ?? '');
                      toast(t('encryption.settings.copied'));
                    }}
                  >
                    <Text>{t('common.copy')}</Text>
                  </Button>
                  <Button
                    size="sm"
                    onPress={() => {
                      client.confirmRecoveryKeySaved();
                      setShown(false);
                    }}
                  >
                    <Text>{t('encryption.settings.saved')}</Text>
                  </Button>
                </View>
              </View>
            ) : (
              <Button variant="outline" size="sm" onPress={() => setShown(true)}>
                <Text>{t('encryption.settings.show')}</Text>
              </Button>
            )}
          </SettingsRow>
        )}
        <SettingsSwitchRow
          title={t('encryption.settings.deniable')}
          description={t('encryption.settings.deniableInfo')}
          value={deniable}
          disabled={status !== 'ready'}
          onValueChange={(value) => {
            client.deniable = value;
          }}
        />
        <SettingsRow
          title={t('encryption.settings.newIdentity')}
          description={t('encryption.settings.newIdentityInfo')}
        >
          <Button
            variant="outline"
            size="sm"
            disabled={status === 'loading'}
            onPress={confirmReset}
          >
            <Text>{t('encryption.settings.reset')}</Text>
          </Button>
        </SettingsRow>
      </SettingsGroup>
      {error ? (
        <Text className="text-xs text-destructive" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      <SettingsMove />
    </View>
  );
}
