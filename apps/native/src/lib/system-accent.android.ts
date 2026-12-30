import { getMaterialColors, isDynamicColorAvailable } from '@expo/ui/jetpack-compose';

// null before Android 12
export const systemAccentColor = (): string | null =>
  isDynamicColorAvailable ? getMaterialColors({ scheme: 'light' }).primary : null;
