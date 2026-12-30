// Native-only: a file on its way into a message (the composer, the share screen)
import { Image } from 'expo-image';
import { FileText } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import type { PickedFile } from '@/lib/chat-state';
import { formatBytes } from '@/lib/utils';

export function FileTile({
  file,
  dimmed = false,
  children,
}: {
  file: PickedFile;
  dimmed?: boolean;
  children?: ReactNode;
}) {
  return (
    <View className="size-20 overflow-hidden rounded-xl border border-border bg-background">
      {file.mimeType.startsWith('image/') ? (
        <Image
          source={{ uri: file.uri }}
          contentFit="cover"
          accessibilityLabel={file.name}
          style={{ width: '100%', height: '100%', opacity: dimmed ? 0.6 : 1 }}
        />
      ) : (
        <View className="flex-1 items-center justify-center gap-1.5 px-2 pb-4">
          <Icon as={FileText} size={20} className="text-link" />
          <Text className="w-full text-center text-xs font-medium" numberOfLines={1}>
            {file.name}
          </Text>
        </View>
      )}
      <View className="absolute bottom-1 left-1 rounded-md bg-background/80 px-1 py-px">
        <Text className="text-xs text-muted-foreground">{formatBytes(file.size)}</Text>
      </View>
      {children}
    </View>
  );
}
