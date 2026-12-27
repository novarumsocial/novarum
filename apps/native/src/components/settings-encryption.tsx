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
import { getErrorMessage } from '@/lib/session';
import { toast } from '@/lib/toast';

export function SettingsEncryption() {
  const { client, status, recoveryKey, deniable } = useE2ee();
  const [shown, setShown] = useState(false);
  const [entered, setEntered] = useState('');
  const [error, setError] = useState('');

  function unlock() {
    if (!client.unlock(entered)) return setError('That is not the recovery key of this account.');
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
      setError(getErrorMessage(cause, 'Could not make a new identity.'));
    }
  }

  // the web asks twice with the same button; a phone asks with an alert
  const confirmReset = () =>
    Alert.alert('Make a new identity?', 'You will lose access to your old messages.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Reset', style: 'destructive', onPress: () => void reset() },
    ]);

  return (
    <View className="gap-2">
      <SettingsGroup
        title="Encryption"
        description="Direct messages, calls and the servers with a lock are encrypted, so only the people in them can read or hear them. Calls with someone on a phone use weaker, 128-bit keys."
      >
        {status === 'locked' && (
          <SettingsRow
            title="Recovery key"
            description="Your identity is on another device. Enter its recovery key to use it here."
            stacked
          >
            <View className="flex-row gap-2">
              <Input
                value={entered}
                onChangeText={setEntered}
                accessibilityLabel="Recovery key"
                placeholder="XXXX-XXXX-XXXX-…"
                autoCapitalize="characters"
                autoCorrect={false}
                autoComplete="off"
                onSubmitEditing={unlock}
                className="flex-1 font-mono"
              />
              <Button disabled={!entered.trim()} onPress={unlock}>
                <Text>Unlock</Text>
              </Button>
            </View>
          </SettingsRow>
        )}
        {status === 'ready' && (
          <SettingsRow
            title="Recovery key"
            description="The only way to read your messages on another device, or to move to another homeserver if this one is gone. Anyone who has it can read them and write as you."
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
                      toast('Recovery key copied');
                    }}
                  >
                    <Text>Copy</Text>
                  </Button>
                  <Button
                    size="sm"
                    onPress={() => {
                      client.confirmRecoveryKeySaved();
                      setShown(false);
                    }}
                  >
                    <Text>I saved it</Text>
                  </Button>
                </View>
              </View>
            ) : (
              <Button variant="outline" size="sm" onPress={() => setShown(true)}>
                <Text>Show</Text>
              </Button>
            )}
          </SettingsRow>
        )}
        <SettingsSwitchRow
          title="Deniable messages"
          description="People still know a message is from you, but can't prove it to anyone else. Off, each message carries your signature."
          value={deniable}
          disabled={status !== 'ready'}
          onValueChange={(value) => {
            client.deniable = value;
          }}
        />
        <SettingsRow
          title="New identity"
          description="Lost your recovery key? Old messages stay unreadable, and people will be told your identity changed."
        >
          <Button
            variant="outline"
            size="sm"
            disabled={status === 'loading'}
            onPress={confirmReset}
          >
            <Text>Reset</Text>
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
