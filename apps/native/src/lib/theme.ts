// Native-only: the web theme's colors in the picked accent. `useThemeVariables` recolors the class names
// (set once, in the root layout) and `useThemeColors` is for places that can't take a class: icon colors
// in props, placeholder text, native switch tracks, ...
import { useColorScheme, vars } from 'nativewind';
import { AppState } from 'react-native';
import { create } from 'zustand';
import theme from '../../theme.generated.json';
import { convert, hueOf } from './oklch';
import { useSettings } from './settings';
import { systemAccentColor } from './system-accent';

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

// 8 less because `primary` sits 8 degrees past the hue, and it's the one that should match the system
function readSystemHue() {
  const color = systemAccentColor();
  const hue = color ? hueOf(color) : null;
  return hue === null ? null : Math.round(hue + 352) % 360;
}

const useSystemHue = create(() => ({ hue: readSystemHue() }));
// the wallpaper may have changed while the app was in the background
AppState.addEventListener('change', (state) => {
  if (state === 'active') useSystemHue.setState({ hue: readSystemHue() });
});

/** `available` is false on iOS, before Android 12 and when the system color is grey */
export function useSystemAccent() {
  const hue = useSystemHue((s) => s.hue);
  const enabled = useSettings((s) => s.systemAccent);
  return { available: hue !== null, hue: enabled ? hue : null };
}

function usePalette() {
  const { colorScheme } = useColorScheme();
  const accentHue = useSettings((s) => s.accentHue);
  const { hue } = useSystemAccent();
  return palette(colorScheme ?? 'dark', hue ?? accentHue);
}

export const useThemeColors = () => usePalette().colors;
export const useThemeVariables = () => usePalette().variables;
