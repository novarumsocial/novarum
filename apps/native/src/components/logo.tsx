// Port of apps/frontend/src/lib/components/logo.svelte
import Svg, { Path } from 'react-native-svg';
import { useThemeColors } from '@/lib/theme';

export function Logo({ size = 28 }: { size?: number }) {
  const colors = useThemeColors();
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        fill={colors.foreground}
        d="M7 12a1 1 0 0 0 2 0 3 3 0 0 1 6 0 1 1 0 0 0 2 0 5 5 0 0 0-10 0ZM11 5a1 1 0 0 0 2 0V4a1 1 0 0 0-2 0ZM18 12a1 1 0 0 0 1 1h1a1 1 0 0 0 0-2h-1a1 1 0 0 0-1 1ZM3 12a1 1 0 0 0 1 1h1a1 1 0 0 0 0-2H4a1 1 0 0 0-1 1ZM5.636 5.636a1 1 0 0 0 0 1.414l.707.707a1 1 0 0 0 1.414-1.414l-.707-.707a1 1 0 0 0-1.414 0ZM16.95 5.636l-.707.707a1 1 0 1 0 1.414 1.414l.707-.707a1 1 0 1 0-1.414-1.414ZM2 15a1 1 0 0 0 0 2h20a1 1 0 0 0 0-2ZM6 19a1 1 0 0 0 0 2h12a1 1 0 0 0 0-2Z"
      />
    </Svg>
  );
}
