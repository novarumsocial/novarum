// Port of apps/frontend/src/lib/components/settings-sso.svelte
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Text } from '@/components/ui/text';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { View } from 'react-native';
import { useAnchor } from '@/lib/anchor';
import { useT } from '@/lib/i18n';
import { getErrorMessage } from '@/lib/session';
import { startSignOn } from '@/lib/sso';
import { SettingsGroup } from './settings-group';
import { SettingsRow } from './settings-row';

type Identities = NonNullable<
  Awaited<
    ReturnType<ReturnType<typeof useAnchor.getState>['client']['auth']['sso']['identities']['get']>
  >['data']
>;

export function SettingsSso({ onPasswordless }: { onPasswordless?: (value: boolean) => void }) {
  const t = useT();
  const { client, auth, homeServer } = useAnchor();
  const [linked, setLinked] = useState<Identities | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');

  const load = useCallback(async () => {
    const { data, error: loadError } = await client.auth.sso.identities.get();
    if (loadError) return setError(getErrorMessage(loadError.value, t('settings.sso.loadError')));
    setLinked(data);
    onPasswordless?.(!data.hasPassword);
  }, [client, onPasswordless, t]);

  // linking comes back through the sso screen, so reload whenever this screen is shown again
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  // configured providers first, then ones linked before the server dropped them
  const rows = [
    ...auth.providers,
    ...(linked?.identities ?? [])
      .filter((identity) => !auth.providers.some((p) => p.id === identity.provider))
      .map((identity) => ({ id: identity.provider, name: identity.name })),
  ];
  if (!rows.length || !linked) return null;

  const link = async (provider: string) => {
    setBusy(provider);
    setError((await startSignOn(provider, { link: true })) ?? '');
    setBusy(null);
  };

  const unlink = async (provider: string) => {
    setBusy(provider);
    setError('');
    const { error: unlinkError } = await client.auth.sso.identities({ provider }).delete();
    if (unlinkError) setError(getErrorMessage(unlinkError.value, t('settings.sso.unlinkError')));
    setBusy(null);
    await load();
  };

  // the email stays on file, so a password reset can always bring a password back
  const removePassword = async () => {
    setBusy('password');
    setError('');
    const { error: removeError } = await client.auth.password.delete({ password });
    if (removeError)
      setError(getErrorMessage(removeError.value, t('settings.sso.removePasswordError')));
    else setPassword('');
    setBusy(null);
    await load();
  };

  return (
    <SettingsGroup
      title={t('settings.sso.title')}
      description={t('settings.sso.description', { server: homeServer })}
    >
      {rows.map((provider) => {
        const identity = linked.identities.find((i) => i.provider === provider.id);
        return (
          <SettingsRow
            key={provider.id}
            title={provider.name}
            description={
              identity
                ? identity.email
                  ? t('settings.sso.linkedAs', { email: identity.email })
                  : t('settings.sso.linked')
                : undefined
            }
          >
            {identity ? (
              <Button
                variant="outline"
                size="sm"
                disabled={busy !== null}
                onPress={() => unlink(provider.id)}
              >
                <Text>{t('settings.sso.unlink')}</Text>
              </Button>
            ) : (
              <Button size="sm" disabled={busy !== null} onPress={() => link(provider.id)}>
                <Text>{t('settings.sso.link')}</Text>
              </Button>
            )}
          </SettingsRow>
        );
      })}
      {linked.hasPassword && linked.identities.length ? (
        <SettingsRow
          title={t('settings.sso.removePassword')}
          description={t('settings.sso.removePasswordDescription')}
          stacked
        >
          <View className="flex-row gap-2">
            <Input
              className="flex-1"
              secureTextEntry
              autoComplete="current-password"
              textContentType="password"
              placeholder={t('settings.security.currentPassword')}
              value={password}
              onChangeText={setPassword}
            />
            <Button
              variant="destructive"
              disabled={busy !== null || !password}
              onPress={removePassword}
            >
              <Text>{t('common.remove')}</Text>
            </Button>
          </View>
        </SettingsRow>
      ) : null}
      {error ? <Text className="px-4 py-3 text-xs text-destructive">{error}</Text> : null}
    </SettingsGroup>
  );
}
