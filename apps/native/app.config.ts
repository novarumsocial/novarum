import type { ExpoConfig } from 'expo/config';
import { execFileSync } from 'node:child_process';

const gitCommitHash =
  process.env.GITHUB_SHA ??
  (() => {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return 'unknown';
    }
  })();

// Same app id as the Capacitor app (apps/mobile) so the native app installs as an update over it
const config: ExpoConfig = {
  name: 'Novarum',
  slug: 'novarum',
  scheme: 'novarum',
  version: '0.3.0', // x-release-please-version
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  ios: {
    bundleIdentifier: 'me.novarum.mobile',
    buildNumber: process.env.BUILD_NUMBER ?? '1',
    supportsTablet: true,
    infoPlist: {
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true }, // http dev homeservers on localhost / LAN
      UIBackgroundModes: ['audio', 'voip'],
      NSCameraUsageDescription: 'Send photos and join video calls',
      NSMicrophoneUsageDescription: 'Talk in voice channels and calls',
      // "Open in Novarum" in the share sheet. A share extension needs an App Group, so a signed build
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'File',
          CFBundleTypeRole: 'Viewer',
          LSHandlerRank: 'Alternate',
          LSItemContentTypes: ['public.data'],
        },
      ],
      LSSupportsOpeningDocumentsInPlace: false, // hands over a copy
    },
    associatedDomains: ['applinks:app.novarum.me'],
  },
  android: {
    package: 'me.novarum.mobile',
    // CI passes its run number, so every build installs as an update (the Capacitor app was 1)
    versionCode: Number(process.env.BUILD_NUMBER ?? 1),
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundImage: './assets/adaptive-background.png',
    },
    permissions: [
      'RECORD_AUDIO',
      'CAMERA',
      'POST_NOTIFICATIONS',
      'MODIFY_AUDIO_SETTINGS',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_MICROPHONE',
      'FOREGROUND_SERVICE_MEDIA_PROJECTION',
    ],
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: true,
        data: [
          { scheme: 'https', host: 'app.novarum.me', pathPrefix: '/i' },
          { scheme: 'https', host: 'app.novarum.me', pathPrefix: '/guilds' },
        ],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
  },
  plugins: [
    'expo-router',
    [
      'expo-splash-screen',
      // the same logo size and dark `sidebar` color as InitialLoader, which takes over from it
      { image: './assets/splash.png', imageWidth: 144, backgroundColor: '#120e12' },
    ],
    'expo-font',
    'expo-image-picker',
    ['expo-video', { supportsBackgroundPlayback: true, supportsPictureInPicture: true }],
    [
      'expo-media-library',
      {
        photosPermission: 'Save images and videos to your photos',
        isAccessMediaLocationEnabled: false,
      },
    ],
    'expo-audio',
    'expo-notifications',
    'expo-unified-push',
    // Novarum in Android's share sheet (see src/app/(app)/guilds/share.tsx)
    [
      'expo-sharing',
      {
        android: {
          enabled: true,
          singleShareMimeTypes: ['*/*'],
          multipleShareMimeTypes: ['*/*'],
        },
      },
    ],
    './plugins/share-intents.ts',
    // OTA updates (see hot-updater.config.ts); the channel is what CI deploys `main` to
    ['@hot-updater/expo', { channel: 'production' }],
    // the foreground service Android needs for screen share (MediaProjection)
    ['@livekit/react-native-expo-plugin', { android: { enableScreenShareService: true } }],
    [
      'expo-build-properties',
      {
        android: { minSdkVersion: 24, usesCleartextTraffic: true },
        ios: { deploymentTarget: '16.4' },
      },
    ],
  ],
  experiments: { typedRoutes: true },
  extra: { gitCommitHash },
};

export default config;
