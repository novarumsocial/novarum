// Native-only: the web theme's colors in the picked accent. `useThemeVariables` recolors the class names
// (set once, in the root layout) and `useThemeColors` is for places that can't take a class: icon colors
// in props, placeholder text, native switch tracks, ...
import { useColorScheme, vars } from 'nativewind';
import theme from '../../theme.generated.json';
import { convert } from './oklch';
import { useSettings } from './settings';

type Token = keyof typeof theme;
type Scheme = 'light' | 'dark';

function build(scheme: Scheme, hue: number) {
  const tokens = Object.entries(theme).map(
    ([name, value]) => [name, convert(value[scheme], hue, theme.background[scheme])!] as const
  );
  return {
    colors: Object.fromEntries(tokens.map(([name, { hex }]) => [name, hex])) as Record<
      Token,
      string
    >,
    variables: vars(
      Object.fromEntries(tokens.map(([name, { channels }]) => [`--${name}`, channels]))
    ),
  };
}

// built once per theme, so every caller gets the same object (no new one per render)
const palettes = new Map<string, ReturnType<typeof build>>();
export function palette(scheme: Scheme, hue: number) {
  const key = `${scheme}-${hue}`;
  const built = palettes.get(key) ?? build(scheme, hue);
  palettes.set(key, built);
  return built;
}

function usePalette() {
  const { colorScheme } = useColorScheme();
  const accentHue = useSettings((s) => s.accentHue);
  return palette(colorScheme ?? 'dark', accentHue);
}

export const useThemeColors = () => usePalette().colors;
export const useThemeVariables = () => usePalette().variables;
