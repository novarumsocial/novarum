// Port of apps/frontend/src/routes/+layout.svelte: theme, fonts and the providers every screen needs
import '@/lib/polyfills';
import '../../global.css';
import {
  IBMPlexSans_400Regular,
  IBMPlexSans_400Regular_Italic,
  IBMPlexSans_500Medium,
  IBMPlexSans_500Medium_Italic,
  IBMPlexSans_600SemiBold,
  IBMPlexSans_600SemiBold_Italic,
  IBMPlexSans_700Bold,
  IBMPlexSans_700Bold_Italic,
  useFonts,
} from '@expo-google-fonts/ibm-plex-sans';
import { IBMPlexMono_400Regular } from '@expo-google-fonts/ibm-plex-mono';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { colorScheme, useColorScheme } from 'nativewind';
import { useEffect, type ReactNode } from 'react';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { InAppBanner } from '@/components/in-app-banner';
import { ToastHost } from '@/components/toast-host';
import { useOpenSheets } from '@/components/ui/sheet';
import '@/lib/notifications'; // sets up the notification handler and tap routing
import { checkForUpdates } from '@/lib/ota';
import { useSettings } from '@/lib/settings';
import { useThemeColors, useThemeVariables } from '@/lib/theme';

void SplashScreen.preventAutoHideAsync();

// with a sheet up, screen readers only read the sheet, not the screen behind it
function HiddenBehindSheets({ children }: { children: ReactNode }) {
  const covered = useOpenSheets((s) => s.count > 0);
  return (
    <View
      style={{ flex: 1 }}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={covered}
    >
      {children}
    </View>
  );
}

export default function RootLayout() {
  const darkMode = useSettings((s) => s.darkMode);
  const followSystemTheme = useSettings((s) => s.followSystemTheme);
  const scheme = useColorScheme().colorScheme;
  const colors = useThemeColors();
  const variables = useThemeVariables();
  const [fontsLoaded] = useFonts({
    IBMPlexSans_400Regular,
    IBMPlexSans_400Regular_Italic,
    IBMPlexSans_500Medium,
    IBMPlexSans_500Medium_Italic,
    IBMPlexSans_600SemiBold,
    IBMPlexSans_600SemiBold_Italic,
    IBMPlexSans_700Bold,
    IBMPlexSans_700Bold_Italic,
    IBMPlexMono_400Regular,
  });

  useEffect(
    () => colorScheme.set(followSystemTheme ? 'system' : darkMode ? 'dark' : 'light'),
    [darkMode, followSystemTheme]
  );
  useEffect(
    () => void checkForUpdates().catch((e) => console.error('Update check failed:', e)),
    []
  );
  useEffect(() => {
    if (fontsLoaded) void SplashScreen.hideAsync();
  }, [fontsLoaded]);

  if (!fontsLoaded) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.background }}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <View style={[{ flex: 1 }, variables]}>
            <BottomSheetModalProvider>
              <StatusBar style={scheme === 'light' ? 'dark' : 'light'} />
              <HiddenBehindSheets>
                <InAppBanner />
                <Stack
                  screenOptions={{
                    headerShown: false,
                    contentStyle: { backgroundColor: colors.background },
                  }}
                />
              </HiddenBehindSheets>
            </BottomSheetModalProvider>
            <ToastHost />
          </View>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
