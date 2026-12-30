// OTA updates served by the novarum-hot-updater Cloudflare Worker (see hot-updater-infra/)
import { d1Database, r2Storage } from '@hot-updater/cloudflare';
import { expo } from '@hot-updater/expo';
import { defineConfig } from 'hot-updater';
import { apiKeys, insights, remoteConfig } from 'hot-updater/plugins';
import { existsSync } from 'node:fs';

if (existsSync('.env.hotupdater')) process.loadEnvFile('.env.hotupdater');

export default defineConfig({
  build: expo(),
  storage: r2Storage({
    bucketName: process.env.HOT_UPDATER_CLOUDFLARE_R2_BUCKET_NAME!,
    accountId: process.env.HOT_UPDATER_CLOUDFLARE_ACCOUNT_ID!,
    credentials: {
      accessKeyId: process.env.HOT_UPDATER_CLOUDFLARE_R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.HOT_UPDATER_CLOUDFLARE_R2_SECRET_ACCESS_KEY!,
    },
  }),
  database: d1Database({
    databaseId: process.env.HOT_UPDATER_CLOUDFLARE_D1_DATABASE_ID!,
    accountId: process.env.HOT_UPDATER_CLOUDFLARE_ACCOUNT_ID!,
    cloudflareApiToken: process.env.HOT_UPDATER_CLOUDFLARE_API_TOKEN!,
  }),
  plugins: [apiKeys(), insights(), remoteConfig()],
  // a bundle only reaches builds with the same native code; CI rebuilds the APK/IPA when this changes
  updateStrategy: 'fingerprint',
  fingerprint: {
    // the fingerprint only sees npm native deps; also track our config plugins/permissions, local modules and icons
    extraSources: {
      ios: [
        'app.config.ts',
        'assets/icon.png',
        'assets/splash.png',
        'modules/*/expo-module.config.json',
        'modules/*/ios/**/*.{swift,m,mm,h,podspec}',
      ],
      android: [
        'app.config.ts',
        'assets/icon.png',
        'assets/splash.png',
        'assets/adaptive-icon.png',
        'assets/adaptive-background.png',
        'modules/*/expo-module.config.json',
        'modules/*/android/build.gradle',
        'modules/*/android/src/**/*',
      ],
    },
  },
});
