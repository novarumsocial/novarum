// Port of apps/frontend/src/lib/components/create-server-dialog.svelte, as a bottom sheet
import { Plus } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Text } from '@/components/ui/text';
import { chat } from '@/lib/chat-state';
import { useSettings } from '@/lib/settings';
import { cn } from '@/lib/utils';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('');

export function CreateServerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const circleIcons = useSettings((s) => s.circleIcons);
  const [name, setName] = useState('');
  const [encrypted, setEncrypted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setName('');
      setEncrypted(false);
      setError('');
    }
  }, [open]);

  async function submit() {
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 32) {
      setError('Server name must be 2–32 characters.');
      return;
    }
    setLoading(true);
    try {
      await chat().createServer({
        id: `srv-${Date.now()}`,
        name: trimmed,
        initials: initials(trimmed),
        down: false,
        canManageChannels: true,
        encrypted,
      });
      onClose();
    } catch {
      setError('Could not create the server.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Create a server"
      subtitle="Give your server a name."
    >
      <View className="gap-4 px-4 pt-3 pb-2">
        <View className="items-center gap-3">
          <View
            className={cn(
              'size-16 items-center justify-center bg-primary',
              circleIcons && 'rounded-full'
            )}
          >
            <Text className="text-lg font-bold text-white">{initials(name) || 'N'}</Text>
          </View>
          <View className="w-full gap-1.5">
            <Text className="text-xs font-medium">Server Name</Text>
            <Input
              sheet
              value={name}
              onChangeText={setName}
              placeholder="My Server"
              maxLength={32}
              autoComplete="off"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={submit}
            />
          </View>
        </View>
        <View className="gap-1.5 border-t border-border pt-3">
          <View className="min-h-11 flex-row items-center justify-between gap-3">
            <Text className="text-sm font-medium">End-to-end encryption</Text>
            <Switch
              value={encrypted}
              onValueChange={setEncrypted}
              accessibilityLabel="End-to-end encryption"
            />
          </View>
          <Text className="text-xs text-muted-foreground">
            {encrypted
              ? 'Only members can read messages, files and canvases. There are no bots or link previews, new members can’t read what was written before they joined, and up to 1,024 people fit.'
              : 'Whoever runs the homeserver can read messages, files and canvases. Bots and link previews work, new members can read everything, and any number of people can join.'}{' '}
            You can’t change this later.
          </Text>
        </View>
        {error ? <Text className="text-sm text-destructive">{error}</Text> : null}
        <View className="flex-row gap-2 border-t border-border pt-3">
          <Button variant="ghost" className="mr-auto" onPress={onClose}>
            <Text>Cancel</Text>
          </Button>
          <Button disabled={loading || !name.trim()} onPress={submit}>
            {loading ? <Spinner /> : <Icon as={Plus} className="text-primary-foreground" />}
            <Text>{loading ? 'Creating…' : 'Create Server'}</Text>
          </Button>
        </View>
      </View>
    </Sheet>
  );
}
