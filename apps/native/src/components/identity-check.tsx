// Port of apps/frontend/src/lib/components/identity-check.svelte
import { ShieldAlert, ShieldCheck, Truck } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { e2ee, useE2ee } from '@/lib/e2ee';
import { useT } from '@/lib/i18n';

type Identity = Awaited<ReturnType<ReturnType<typeof e2ee>['client']['lookup']>>;

// whether someone's encryption identity is really theirs, and the number to compare to find out
export function IdentityCheck({
  username,
  homeserver,
  name,
}: {
  username: string;
  homeserver: string;
  name: string;
}) {
  const ready = useE2ee((s) => s.status === 'ready');
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const [identity, setIdentity] = useState<Identity>(null);

  const load = () =>
    e2ee()
      .client.lookup({ username, homeserver })
      .catch(() => null)
      .then(setIdentity);

  useEffect(() => {
    if (ready) void load();
    // only for someone else, not on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, username, homeserver]);

  if (!identity) return null;
  const { handle, fingerprint, trust, safetyNumber, movedFrom } = identity;
  const accept = (verified: boolean) => {
    e2ee().client.accept(handle, fingerprint, verified);
    void load();
  };

  return (
    <View className="mt-3 gap-2">
      <Text className="text-xs font-bold tracking-wider text-muted-foreground uppercase">
        {t('encryption.identity.title')}
      </Text>
      {trust !== 'unverified' && (
        <View className="flex-row items-start gap-2">
          <Icon
            as={trust === 'verified' ? ShieldCheck : ShieldAlert}
            size={16}
            className={trust === 'verified' ? 'text-emerald-500' : 'text-amber-500'}
          />
          <Text className="min-w-0 flex-1 text-sm text-foreground/80">
            {trust === 'verified'
              ? t('encryption.identity.verified')
              : t('encryption.identity.changed', { name })}
          </Text>
        </View>
      )}
      {movedFrom && (
        <View className="flex-row items-start gap-2">
          <Icon as={Truck} size={16} className="text-muted-foreground" />
          <Text className="min-w-0 flex-1 text-sm text-foreground/80">
            {t('encryption.identity.moved', { from: movedFrom })}
          </Text>
        </View>
      )}
      {expanded ? (
        <>
          <View
            accessible
            accessibilityLabel={t('encryption.identity.safetyNumber', { number: safetyNumber })}
            className="flex-row flex-wrap border border-border p-2"
          >
            {safetyNumber.split(' ').map((group, index) => (
              <Text key={index} className="w-1/4 py-0.5 text-center font-mono text-xs">
                {group}
              </Text>
            ))}
          </View>
          <Text className="text-xs text-muted-foreground">
            {t('encryption.identity.compare', { name })}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button size="sm" onPress={() => accept(true)}>
              <Text>{t('encryption.identity.matches')}</Text>
            </Button>
            {trust !== 'unverified' && (
              <Button variant="outline" size="sm" onPress={() => accept(false)}>
                <Text>
                  {trust === 'changed'
                    ? t('encryption.identity.accept')
                    : t('encryption.identity.unverify')}
                </Text>
              </Button>
            )}
          </View>
        </>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onPress={() => setExpanded(true)}
        >
          <Text>
            {trust === 'verified' ? t('encryption.identity.show') : t('encryption.identity.verify')}
          </Text>
        </Button>
      )}
    </View>
  );
}
