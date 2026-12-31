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
import { useT } from '@/lib/i18n';
import { friends } from '@/lib/friends';
import { getErrorMessage } from '@/lib/session';

export function SettingsMove() {
  const t = useT();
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
      setError(getErrorMessage(cause, t('encryption.move.failed')));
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
        placeholder={t('encryption.move.homeserversPlaceholder')}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
      />
    </View>
  );

  return (
    <>
      <SettingsGroup
        title={t('encryption.move.title')}
        description={t('encryption.move.description')}
      >
        {movedFrom.map((from) => (
          <SettingsRow
            key={from}
            title={t('encryption.move.from', { from })}
            description={t('encryption.move.missing')}
            stacked
          >
            {!open && (
              <View className="gap-2">
                {homeserversField(t('encryption.move.homeservers'))}
                <Button
                  size="sm"
                  className="self-start"
                  disabled={moving || !homeservers.trim()}
                  onPress={() => void run((names) => client.sendPort(from, names))}
                >
                  <Text>{moving ? t('encryption.move.asking') : t('encryption.move.ask')}</Text>
                </Button>
              </View>
            )}
          </SettingsRow>
        ))}
        <SettingsRow
          title={t('encryption.move.here')}
          description={open ? t('encryption.move.hereOpenInfo') : t('encryption.move.hereInfo')}
          stacked={open}
        >
          {open ? (
            <View className="gap-3">
              <View className="gap-1.5">
                <Text className="text-xs font-medium">{t('encryption.move.handle')}</Text>
                <Input
                  value={handle}
                  onChangeText={setHandle}
                  accessibilityLabel={t('encryption.move.handle')}
                  placeholder={t('encryption.move.handlePlaceholder')}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                />
              </View>
              <View className="gap-1.5">
                <Text className="text-xs font-medium">{t('encryption.move.recoveryKey')}</Text>
                <Input
                  value={recoveryKey}
                  onChangeText={setRecoveryKey}
                  accessibilityLabel={t('encryption.move.recoveryKey')}
                  placeholder="XXXX-XXXX-XXXX-…"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  autoComplete="off"
                  className="font-mono"
                />
              </View>
              {homeserversField(t('encryption.move.friendHomeservers'))}
              <Text className="text-xs text-muted-foreground">{t('encryption.move.keyInfo')}</Text>
              <View className="flex-row gap-2">
                <Button
                  size="sm"
                  disabled={moving || !handle.trim() || !recoveryKey.trim() || status === 'loading'}
                  onPress={() => void run((names) => client.port(handle, recoveryKey, names))}
                >
                  <Text>{moving ? t('encryption.move.moving') : t('encryption.move.move')}</Text>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={moving}
                  onPress={() => setOpen(false)}
                >
                  <Text>{t('common.cancel')}</Text>
                </Button>
              </View>
            </View>
          ) : (
            <Button variant="outline" size="sm" onPress={() => setOpen(true)}>
              <Text>{t('encryption.move.move')}</Text>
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
          <Text className="text-xs font-medium">{result.homeserver}</Text> {describeMove(result, t)}
        </Text>
      ))}
    </>
  );
}
