// Port of apps/frontend/src/lib/components/accent-picker.svelte
import { Check } from 'lucide-react-native';
import { useColorScheme } from 'nativewind';
import { Pressable, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import { convert } from '@/lib/oklch';
import { accentPresets, useSettings } from '@/lib/settings';
import { palette } from '@/lib/theme';
import { Icon } from './ui/icon';
import { Slider } from './ui/slider';

// starts at 8 because `primary` sits 8 degrees past the hue
const rainbow = Array.from(
  { length: 13 },
  (_, i) => convert(`oklch(0.65 0.11 ${i * 30 + 8})`, 0, 'oklch(0 0 0)')!.hex
);

export function AccentPicker() {
  const t = useT();
  const accentHue = useSettings((s) => s.accentHue);
  const update = useSettings((s) => s.update);
  const scheme = useColorScheme().colorScheme ?? 'dark';

  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap gap-2">
        {accentPresets.map(({ name, hue }) => {
          const { primary, link, accent } = palette(scheme, hue).colors;
          const active = accentHue === hue;
          return (
            <Pressable
              key={hue}
              role="button"
              accessibilityLabel={t(`settings.appearance.accent.${name}`)}
              accessibilityState={{ selected: active }}
              onPress={() => update({ accentHue: hue })}
              className={cn(
                'size-11 rounded-full border-2 border-transparent p-0.5',
                active && 'border-ring'
              )}
            >
              <View className="flex-1 items-center justify-center overflow-hidden rounded-full">
                <View className="absolute inset-0">
                  <View className="flex-1" style={{ backgroundColor: primary }} />
                  <View className="flex-1 flex-row">
                    <View className="flex-1" style={{ backgroundColor: accent }} />
                    <View className="flex-1" style={{ backgroundColor: link }} />
                  </View>
                </View>
                {active && (
                  <View className="rounded-full bg-primary p-0.5">
                    <Icon as={Check} className="size-4 text-primary-foreground" />
                  </View>
                )}
              </View>
            </Pressable>
          );
        })}
      </View>
      <Slider
        label={t('settings.appearance.accentHue')}
        value={accentHue / 359}
        onCommit={(value) => update({ accentHue: Math.round(value * 359) })}
        track={
          <Svg width="100%" height={6}>
            <Defs>
              <LinearGradient id="hues">
                {rainbow.map((color, i) => (
                  <Stop key={i} offset={i / 12} stopColor={color} />
                ))}
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#hues)" />
          </Svg>
        }
      />
    </View>
  );
}
