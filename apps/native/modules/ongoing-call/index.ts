import { requireOptionalNativeModule } from 'expo';
import { AppRegistry, Platform } from 'react-native';

// Android only (android/): the foreground service that keeps a call going with the screen off or another app
// open. null on iOS (UIBackgroundModes covers it) and in builds without the module.
export const OngoingCall = requireOptionalNativeModule<{
  /** Safe to call again during a call: picks up the microphone once its permission is granted. */
  start(title: string, text: string): void;
  stop(): void;
}>('OngoingCall');

// React Native pauses JS timers in the background unless a headless task runs. LiveKit's pings are timers, so
// without this a call times out while the screen is off. CallService starts this task, and ends it itself.
if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask('OngoingCall', () => () => new Promise<void>(() => {}));
}
