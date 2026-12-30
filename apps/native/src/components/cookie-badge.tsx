// Port of the web's `shape-cookie` utility (apps/frontend/src/routes/layout.css): an icon on a scalloped badge
import type { LucideIcon, LucideProps } from 'lucide-react-native';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useThemeColors } from '@/lib/theme';

export function CookieBadge({
  icon: Icon,
  size = 96,
  iconSize = 36,
  ...props
}: Omit<LucideProps, 'size'> & { icon: LucideIcon; size?: number; iconSize?: number }) {
  const colors = useThemeColors();
  return (
    <View>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Path
          fill={colors.primary}
          d="M43.0 4.2Q50.0 -3.0 57.0 4.2Q64.0 11.5 74.0 10.4Q84.1 9.4 84.8 19.4Q85.5 29.5 93.9 35.1Q102.2 40.8 96.3 49.0Q90.4 57.1 93.1 66.8Q95.9 76.5 86.1 79.0Q76.4 81.4 72.2 90.6Q68.1 99.8 59.1 95.4Q50.0 91.0 40.9 95.4Q31.9 99.8 27.8 90.6Q23.6 81.4 13.9 79.0Q4.1 76.5 6.9 66.8Q9.6 57.1 3.7 49.0Q-2.2 40.8 6.1 35.1Q14.5 29.5 15.2 19.4Q15.9 9.4 26.0 10.4Q36.0 11.5 43.0 4.2Z"
        />
      </Svg>
      <View className="absolute inset-0 items-center justify-center">
        <Icon size={iconSize} color={colors['primary-foreground']} {...props} />
      </View>
    </View>
  );
}
