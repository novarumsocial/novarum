// Port of apps/frontend/src/lib/components/settings-move.svelte
import { describeMove, type MoveResult } from 'anchor/e2ee-client';
import { useState } from 'react';
import { View } from 'react-native';
import { SettingsGroup } from '@/components/settings-group';
import { SettingsRow } from '@/components/settings-row';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { chat } from '@/lib/chat-state';
import { useE2ee } from '@/lib/e2ee';
import { friends } from '@/lib/friends';
import { getErrorMessage } from '@/lib/session';

export function SettingsMove() {
  const { client, status, movedFrom } = useE2ee();
  const [open, setOpen] = useState(false);
  const [handle, setHandle] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');
  const [homeservers, setHomeservers] = useState('');
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState<MoveResult[]>([]);

  async function run(move: (homeservers: string[]) => Promise<MoveResult[]>) {
    setMoving(true);
    setError('');
    setResults([]);
    try {
      setResults(await move(homeservers.split(/[\s,]+/)));
      setOpen(false);
      setHandle('');
      setRecoveryKey('');
      setHomeservers('');
      void chat().recoverRealtimeState();
      void friends().load();
    } catch (cause) {
      setError(getErrorMessage(cause, 'Could not move your account.'));
    } finally {
      setMoving(false);
    }
  }

  const homeserversField = (label: string) => (
    <View className="gap-1.5">
      <Text className="text-xs font-medium">{label}</Text>
      <Input
        value={homeservers}
        onChangeText={setHomeservers}
        accessibilityLabel={label}
        placeholder="example.com, chat.example.org"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
      />
    </View>
  );

  return (
    <>
      <SettingsGroup
        title="Move from another homeserver"
        description="Bring an account you had elsewhere, even if its homeserver is gone. This account takes over its key, so your friends, chats and servers know it is you."
      >
        {movedFrom.map((from) => (
          <SettingsRow
            key={from}
            title={`Moved from ${from}`}
            description="Is a friend or server missing? Ask the homeserver it is on."
            stacked
          >
            {!open && (
              <View className="gap-2">
                {homeserversField('Homeservers')}
                <Button
                  size="sm"
                  className="self-start"
                  disabled={moving || !homeservers.trim()}
                  onPress={() => void run((names) => client.sendPort(from, names))}
                >
                  <Text>{moving ? 'Asking…' : 'Ask'}</Text>
                </Button>
              </View>
            )}
          </SettingsRow>
        ))}
        <SettingsRow
          title="Move an account here"
          description={
            open
              ? "People who verified your old account keep trusting you. Messages that only your old homeserver had can't be moved."
              : 'You need the handle and the recovery key of your old account.'
          }
          stacked={open}
        >
          {open ? (
            <View className="gap-3">
              <View className="gap-1.5">
                <Text className="text-xs font-medium">Old handle</Text>
                <Input
                  value={handle}
                  onChangeText={setHandle}
                  accessibilityLabel="Old handle"
                  placeholder="@ana:example.com"
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                />
              </View>
              <View className="gap-1.5">
                <Text className="text-xs font-medium">Its recovery key</Text>
                <Input
                  value={recoveryKey}
                  onChangeText={setRecoveryKey}
                  accessibilityLabel="Its recovery key"
                  placeholder="XXXX-XXXX-XXXX-…"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  autoComplete="off"
                  className="font-mono"
                />
              </View>
              {homeserversField(
                'Homeservers your friends and servers are on, if this is a new device'
              )}
              <Text className="text-xs text-muted-foreground">
                The old recovery key becomes the one of this account.
              </Text>
              <View className="flex-row gap-2">
                <Button
                  size="sm"
                  disabled={moving || !handle.trim() || !recoveryKey.trim() || status === 'loading'}
                  onPress={() => void run((names) => client.port(handle, recoveryKey, names))}
                >
                  <Text>{moving ? 'Moving…' : 'Move'}</Text>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={moving}
                  onPress={() => setOpen(false)}
                >
                  <Text>Cancel</Text>
                </Button>
              </View>
            </View>
          ) : (
            <Button variant="outline" size="sm" onPress={() => setOpen(true)}>
              <Text>Move</Text>
            </Button>
          )}
        </SettingsRow>
      </SettingsGroup>
      {error ? (
        <Text className="text-xs text-destructive" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      {results.map((result) => (
        <Text key={result.homeserver} className="text-xs text-muted-foreground">
          <Text className="text-xs font-medium">{result.homeserver}</Text> {describeMove(result)}
        </Text>
      ))}
    </>
  );
}
