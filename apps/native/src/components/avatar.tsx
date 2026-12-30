// Port of apps/frontend/src/lib/components/avatar.svelte + animated-image.svelte
// expo-image plays GIFs and caches on disk; `focused={false}` pauses them like the web's frozen frame.
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useSettings } from '@/lib/settings';
import { cn } from '@/lib/utils';
import { Text } from './ui/text';

// avatars and server icons are squircle-like unless "Round icons" is on
export const useIconRadius = (guild = false) =>
  useSettings((s) =>
    s.circleIcons && !(guild && s.keepSquaredGuildIcons) ? 'rounded-full' : 'rounded-icon'
  );

export function Avatar({
  src,
  name,
  className,
  focused = false,
  fallback,
  bgColor,
  textClassName,
  guild = false,
}: {
  src?: string | null;
  name: string;
  className?: string;
  focused?: boolean;
  fallback?: string;
  bgColor?: string | null;
  // the initial's size, for big avatars
  textClassName?: string;
  guild?: boolean;
}) {
  const radius = useIconRadius(guild);
  const [failed, setFailed] = useState(false);
  const imageRef = useRef<Image>(null);

  useEffect(() => setFailed(false), [src]);
  useEffect(() => {
    // The native view may be gone or not attached yet (frozen/recycled screens); `autoplay` covers that case.
    const image = imageRef.current;
    (focused ? image?.startAnimating() : image?.stopAnimating())?.catch(() => {});
  }, [focused]);

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={name}
      className={cn(
        'size-10 shrink-0 items-center justify-center overflow-hidden bg-primary/20',
        radius,
        className
      )}
      style={bgColor ? { backgroundColor: bgColor } : undefined}
    >
      {src && !failed ? (
        <Image
          ref={imageRef}
          source={{ uri: src }}
          contentFit="contain"
          autoplay={focused}
          cachePolicy="memory-disk"
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%' }}
        />
      ) : (
        <Text className={cn('font-semibold', bgColor && 'text-white', textClassName)}>
          {fallback || name.charAt(0).toUpperCase() || '?'}
        </Text>
      )}
    </View>
  );
}
