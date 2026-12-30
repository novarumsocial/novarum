import { getNotificationPermission, notificationsSupported } from './notifications';

export type TimeFormat = 'auto' | '12hr' | '24hr';
export type NoiseSuppressionModel = 'deepfilternet' | 'rnnoise';
export type SidebarDirection = 'top' | 'left';

export const noiseModelLabels: Record<NoiseSuppressionModel, string> = {
  deepfilternet: 'DeepFilterNet 3',
  rnnoise: 'RNNoise',
};

export type ScreenShareResolution = '720' | '1080' | '1440' | 'source';
export type ScreenShareFrameRate = 15 | 30 | 60;

export const screenShareResolutionLabels: Record<ScreenShareResolution, string> = {
  '720': '720p',
  '1080': '1080p',
  '1440': '1440p',
  source: 'Source',
};
export const screenShareFrameRates: ScreenShareFrameRate[] = [15, 30, 60];

export const accentPresets = [
  { name: 'mauve', hue: 330 },
  { name: 'rose', hue: 5 },
  { name: 'clay', hue: 45 },
  { name: 'olive', hue: 105 },
  { name: 'green', hue: 150 },
  { name: 'teal', hue: 190 },
  { name: 'blue', hue: 245 },
  { name: 'violet', hue: 290 },
];

type Settings = {
  pushNotifications: boolean;
  messagePreview: boolean;
  mentionSound: boolean;
  showOnlineStatus: boolean;
  compactMode: boolean;
  showMemberList: boolean;
  sidebarDirection: SidebarDirection;
  circleIcons: boolean;
  keepSquaredGuildIcons: boolean;
  roundedBorders: boolean;
  darkMode: boolean;
  accentHue: number;
  noiseCancellation: boolean;
  noiseSuppressionModel: NoiseSuppressionModel;
  noiseSuppressionLevel: number;
  noiseSuppressionAuto: boolean;
  voiceEchoCancellation: boolean;
  voiceAutoGainControl: boolean;
  voiceInputDeviceId: string;
  voiceOutputDeviceId: string;
  videoInputDeviceId: string;
  screenShareSystemAudio: boolean;
  screenShareResolution: ScreenShareResolution;
  screenShareFrameRate: ScreenShareFrameRate;
  othersCallSounds: boolean;
  notificationVolume?: number;
  timeFormat: TimeFormat;
  language: string;
};

const defaults: Settings = {
  // the desktop app is allowed to notify out of the box (apps/electron/src/main.ts grants it)
  pushNotifications: typeof window !== 'undefined' && !!window.electron,
  messagePreview: true,
  mentionSound: true,
  showOnlineStatus: true,
  compactMode: false,
  showMemberList: true,
  sidebarDirection: 'left',
  circleIcons: false,
  keepSquaredGuildIcons: false,
  roundedBorders: false,
  darkMode: true,
  accentHue: 330,
  noiseCancellation: true,
  noiseSuppressionModel: 'deepfilternet',
  noiseSuppressionLevel: 30,
  noiseSuppressionAuto: true,
  voiceEchoCancellation: true,
  voiceAutoGainControl: true,
  voiceInputDeviceId: 'default',
  voiceOutputDeviceId: 'default',
  videoInputDeviceId: 'default',
  screenShareSystemAudio: true,
  screenShareResolution: '1080',
  screenShareFrameRate: 30,
  othersCallSounds: true,
  notificationVolume: 0.5,
  timeFormat: 'auto',
  language: 'en',
};

async function load(): Promise<Settings> {
  if (typeof localStorage === 'undefined') return { ...defaults };
  try {
    const raw = localStorage.getItem('settings');
    const value = raw ? { ...defaults, ...JSON.parse(raw) } : { ...defaults };
    return {
      ...value,
      pushNotifications:
        value.pushNotifications &&
        // phones have no Notification api; their permission is asked natively when registering
        (!notificationsSupported() || (await getNotificationPermission()) === 'granted'),
    };
  } catch {
    return { ...defaults };
  }
}

class SettingsStore {
  value = $state<Settings>({ ...defaults });
  /** Resolves once the saved settings have replaced the defaults. */
  ready = Promise.resolve();
  constructor() {
    if (typeof localStorage === 'undefined') return;
    this.ready = load().then((value) => {
      this.value = value;
      $effect.root(() => {
        $effect(() => {
          localStorage.setItem('settings', JSON.stringify(this.value));
        });
      });
    });
  }
}

export const settings = new SettingsStore();

export const settingsDialog = $state({ open: false });
