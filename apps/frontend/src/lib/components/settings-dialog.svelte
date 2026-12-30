<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import * as Tabs from '#lib/components/ui/tabs/index.js';
  import type { LaunchPrefs } from '#lib/electron-api.ts';
  import { Switch } from '#lib/components/ui/switch/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import * as RadioGroup from '#lib/components/ui/radio-group/index.ts';
  import {
    User,
    Palette,
    Bell,
    Volume2,
    LogOut,
    Camera,
    Languages,
    ShieldCheck,
    Smartphone,
    Copy,
    Check,
    LoaderCircle,
    Mail,
    Trash2,
    Monitor,
    RefreshCw,
    Download,
    Heart,
    RotateCw,
  } from '@lucide/svelte';
  import { anchor } from '#lib/anchor.svelte.ts';
  import { goto } from '$app/navigation';
  import { getErrorMessage, useSession } from '#lib/session.svelte.ts';
  import AvatarCropDialog from './avatar-crop-dialog.svelte';
  import Avatar from './avatar.svelte';
  import AnimatedImage from './animated-image.svelte';
  import {
    noiseModelLabels,
    settings,
    type NoiseSuppressionModel,
    type SidebarDirection,
    type TimeFormat,
  } from '#lib/settings.svelte.ts';
  import { VENMIC_DEVICE_LABEL, type Voice } from '#lib/voice.svelte.ts';
  import { chat } from '#lib/chat-state.svelte.ts';
  import {
    getNotificationPermission,
    notificationSound,
    notificationsSupported,
    requestNotificationPermission,
  } from '#lib/notifications.ts';
  import { disablePush, enablePush, pushAvailable } from '#lib/push.ts';
  import { notificationSettings } from '#lib/notification-settings.svelte.ts';
  import { onMount } from 'svelte';
  import { getAnchorInfo } from '#lib/api.ts';
  import * as ColorPicker from '#lib/components/ui/color-picker/index.js';
  import * as Popover from '#lib/components/ui/popover/index.js';
  import * as Select from '#lib/components/ui/select/index.js';
  import { Slider } from '#lib/components/ui/slider/index.js';
  import QRCode from 'qrcode';
  import { cn } from '#lib/utils.ts';
  import { languageOptions, t } from '#lib/i18n.svelte.ts';
  import SettingsGroup from './settings-group.svelte';
  import SettingsSso from './settings-sso.svelte';
  import SettingsRow from './settings-row.svelte';
  import ScreenShareQuality from './screen-share-quality.svelte';
  import SettingsDevices from './settings-devices.svelte';
  import MicTest from './mic-test.svelte';
  import AccentPicker from './accent-picker.svelte';

  let { open = $bindable(false), voice }: { open: boolean; voice: Voice } = $props();

  const session = useSession();
  let displayName = $state('');
  let email = $state('');
  let about = $state('');
  let avatarInput: HTMLInputElement;
  let bannerInput: HTMLInputElement;
  let selectedAvatarColor = $state(session.user?.avatarColor ?? '#005f78');
  let savedAvatarColor = $state(session.user?.avatarColor ?? '#005f78');
  let avatarColorOpen = $state(false);
  let speakingRingOpen = $state(false);
  let avatarColorLoading = $state(false);
  let avatarColorError = $state<string | null>(null);
  let selectedSpeakingRing = $state(session.user?.speakingRingColor ?? '#00d492');
  let savedSpeakingRing = $state(session.user?.speakingRingColor ?? '#00d492');
  let cropFile = $state<File | null>(null);
  let cropTarget = $state<'avatar' | 'banner'>('avatar');
  let cropOpen = $state(false);
  let mediaLoading = $state<'avatar' | 'banner' | null>(null);
  let mediaError = $state<string | null>(null);
  let aboutLoading = $state(false);
  let aboutError = $state<string | null>(null);
  let aboutSaved = $state(false);
  let logoutLoading = $state(false);
  let confirmLogout = $state(false);
  let confirmLogoutTimer: ReturnType<typeof setTimeout> | undefined;
  let audioDevices = $state<{
    input: MediaDeviceInfo[];
    output: MediaDeviceInfo[];
    camera: MediaDeviceInfo[];
  }>({
    input: [],
    output: [],
    camera: [],
  });
  let audioDeviceError = $state<string | null>(null);
  let activeTab = $state('account');
  let mfaOptions = $state<('EMAIL' | 'TOTP')[]>([]);
  let mfaLoaded = $state(false);
  // accounts made through single sign-on have no password, so no two-step verification of their own
  let passwordless = $state(false);
  let mfaLoading = $state(false);
  let mfaError = $state<string | null>(null);
  let mfaPassword = $state('');
  let emailMfaLoading = $state(false);
  let totpState = $state<'idle' | 'setup' | 'enabled' | 'error'>('idle');
  let totpUri = $state('');
  let totpSecret = $state('');
  let totpQr = $state('');
  let totpCode = $state('');
  let totpLoading = $state(false);
  let totpError = $state<string | null>(null);
  let totpMfaLoading = $state(false);
  let secretCopied = $state(false);
  let totpDeleteLoading = $state(false);
  let confirmTotpDelete = $state(false);
  let confirmTotpTimer: ReturnType<typeof setTimeout> | undefined;

  let anchorVersion = $state<string | null>();
  const desktopVersion = await window.electron?.getVersion();
  let launchPrefs = $state(await window.electron?.getLaunchPrefs());
  const setLaunchPref = async (prefs: Partial<LaunchPrefs>) =>
    (launchPrefs = await window.electron?.setLaunchPrefs(prefs));
  let update = $state(await window.electron?.getUpdateStatus());
  $effect(() => window.electron?.onUpdateStatus((status) => (update = status)));
  const checkForUpdates = async () => {
    update = { status: 'checking' };
    update = await window.electron!.checkForUpdates();
  };
  const updateMessage = $derived(
    update &&
      {
        idle: t(`settings.desktop.update.${launchPrefs?.autoUpdate ? 'idleOn' : 'idleOff'}`),
        checking: t('settings.desktop.update.checking'),
        current: t('settings.desktop.update.current'),
        available: t('settings.desktop.update.available', { version: update.version ?? '' }),
        downloading: t('settings.desktop.update.downloading', {
          version: update.version ?? '',
          percent: Math.round(update.percent ?? 0),
        }),
        downloaded: t('settings.desktop.update.downloaded', { version: update.version ?? '' }),
        unsupported: t('settings.desktop.update.unsupported'),
        error: t('settings.desktop.update.error'),
      }[update.status]
  );
  const frontendVersion = __FRONTEND_VERSION__;
  const gitCommit = __GIT_COMMIT_HASH__.slice(0, 7);

  let css = $state(
    localStorage.getItem('quickcss') ||
      '/* type your custom CSS code here (e.g. a shadcn-ui layout.css) */'
  );

  $effect(() => {
    if (!open || anchorVersion !== undefined) return;

    anchorVersion = null;
    void getAnchorInfo(anchor.homeServer)
      .then((info) => (anchorVersion = info.version ?? null))
      .catch(() => {});
  });

  $effect(() => {
    if (!session.user) return;
    displayName = session.user.displayName ?? '';
    email = session.user.email ?? '';
    about = session.user.about ?? '';
    const avatarColor = session.user.avatarColor ?? '#6366F1';
    selectedAvatarColor = avatarColor;
    savedAvatarColor = avatarColor;
    const speakingRing = session.user.speakingRingColor ?? '#00d492';
    selectedSpeakingRing = speakingRing;
    savedSpeakingRing = speakingRing;
  });

  $effect(() => {
    if (!avatarColorOpen) selectedAvatarColor = savedAvatarColor;
  });

  $effect(() => {
    if (!speakingRingOpen) selectedSpeakingRing = savedSpeakingRing;
  });

  $effect(() => {
    if (open && activeTab === 'security' && !mfaLoaded && !mfaLoading && !mfaError) {
      void loadMfaStatus();
    }
  });

  $effect(() => {
    if (open) return;
    activeTab = 'account';
    mfaOptions = [];
    mfaLoaded = false;
    mfaError = null;
    totpState = 'idle';
    totpUri = '';
    totpSecret = '';
    totpQr = '';
    totpCode = '';
    totpError = null;
    secretCopied = false;
    totpMfaLoading = false;
    totpDeleteLoading = false;
    confirmTotpDelete = false;
    clearTimeout(confirmTotpTimer);
  });

  onMount(() => {
    void refreshAudioDevices();
    navigator.mediaDevices.addEventListener('devicechange', refreshAudioDevices);

    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', refreshAudioDevices);
    };
  });

  function selectMedia(event: Event, target: 'avatar' | 'banner') {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file) return;

    if (!['image/gif', 'image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      mediaError = t('settings.account.imageTypeError');
      return;
    }

    mediaError = null;
    if (file.type === 'image/gif') {
      void uploadMedia(file, target);
      return;
    }

    cropTarget = target;
    cropFile = file;
    cropOpen = true;
  }

  async function uploadMedia(blob: Blob, target: 'avatar' | 'banner') {
    mediaLoading = target;
    mediaError = null;
    const type = blob.type === 'image/gif' ? 'image/gif' : 'image/png';
    const file = new File([blob], `${target}.${type === 'image/gif' ? 'gif' : 'png'}`, { type });
    const uploadError = t(
      `settings.account.upload${target === 'avatar' ? 'Avatar' : 'Banner'}Error`
    );

    try {
      const result =
        target === 'avatar'
          ? await anchor.client.user.avatar.post({ avatar: file })
          : await anchor.client.user.banner.post({ banner: file });
      if (result.error || !result.data || 'error' in result.data) {
        mediaError = uploadError;
        return;
      }
      chat.updateUserProfile(result.data.user.id, result.data.user);
      await session.refresh();
    } catch {
      mediaError = uploadError;
    } finally {
      mediaLoading = null;
    }
  }

  async function saveAbout() {
    aboutLoading = true;
    aboutError = null;
    aboutSaved = false;

    try {
      const result = await anchor.client.user.about.post({ about: about.trim() || null });
      if (result.error || !result.data || 'error' in result.data) {
        aboutError = t('settings.account.aboutError');
        return;
      }

      chat.updateUserProfile(result.data.user.id, result.data.user);
      await session.refresh();
      aboutSaved = true;
    } catch {
      aboutError = t('settings.account.aboutError');
    } finally {
      aboutLoading = false;
    }
  }

  async function saveAvatarColor() {
    avatarColorLoading = true;
    avatarColorError = null;

    try {
      const result = await anchor.client.user.avatar.color.post({
        avatarColor: selectedAvatarColor.toUpperCase(),
        speakingRingColor: selectedSpeakingRing.toUpperCase(),
      });
      if (result.error || !result.data || 'error' in result.data) {
        avatarColorError = t('settings.account.avatarColorError');
        return;
      }

      selectedAvatarColor = result.data.avatarColor;
      savedAvatarColor = result.data.avatarColor;
      selectedSpeakingRing = result.data.speakingRingColor;
      savedSpeakingRing = result.data.speakingRingColor;
      if (session.user) {
        chat.updateUserProfile(session.user.id, {
          avatarColor: result.data.avatarColor,
          speakingRingColor: result.data.speakingRingColor,
        });
      }
      await session.refresh();
      avatarColorOpen = false;
    } catch {
      avatarColorError = t('settings.account.avatarColorError');
    } finally {
      avatarColorLoading = false;
    }
  }

  async function logout() {
    logoutLoading = true;
    await anchor.client.auth.logout.post();
    session.forget(anchor.homeServer);
    const me = await anchor.client.auth.me.get();
    if (!me.data) {
      window.location.href = '/login';
    }
  }

  async function loadMfaStatus() {
    mfaLoading = true;
    mfaError = null;

    try {
      const result = await anchor.client.auth.mfa.get();
      if (result.error || !result.data) {
        mfaError = getErrorMessage(result.error?.value, t('settings.security.loadError'));
        return;
      }

      mfaOptions = result.data.mfaOptions;
      mfaLoaded = true;
      if (mfaOptions.includes('TOTP')) {
        totpState = 'enabled';
      } else {
        await loadTotpSetup();
      }
    } catch (error) {
      mfaError = getErrorMessage(error, t('settings.security.loadError'));
    } finally {
      mfaLoading = false;
    }
  }

  async function toggleEmailMfa(enable: boolean) {
    if (!mfaPassword) return void (mfaError = t('settings.security.missingPassword'));
    emailMfaLoading = true;
    mfaError = null;

    try {
      const result = await anchor.client.auth.mfa.email.toggle.post({
        enable,
        password: mfaPassword,
      });
      if (result.error) {
        mfaError = getErrorMessage(result.error.value, t('settings.security.updateEmailError'));
        return;
      }

      mfaOptions = enable
        ? [...new Set([...mfaOptions, 'EMAIL' as const])]
        : mfaOptions.filter((option) => option !== 'EMAIL');
    } catch (error) {
      mfaError = getErrorMessage(error, t('settings.security.updateEmailError'));
    } finally {
      emailMfaLoading = false;
    }
  }

  async function toggleTotpMfa(enable: boolean) {
    if (!mfaPassword) return void (mfaError = t('settings.security.missingPassword'));
    totpMfaLoading = true;
    mfaError = null;

    try {
      const result = await anchor.client.auth.mfa.totp.toggle.post({
        enable,
        password: mfaPassword,
      });
      if (result.error) {
        mfaError = getErrorMessage(
          result.error.value,
          t('settings.security.updateAuthenticatorError')
        );
        return;
      }

      mfaOptions = enable
        ? [...new Set([...mfaOptions, 'TOTP' as const])]
        : mfaOptions.filter((option) => option !== 'TOTP');
    } catch (error) {
      mfaError = getErrorMessage(error, t('settings.security.updateAuthenticatorError'));
    } finally {
      totpMfaLoading = false;
    }
  }

  async function loadTotpSetup() {
    totpLoading = true;
    totpError = null;

    try {
      const result = await anchor.client.auth.mfa.totp.qr.get();
      if (result.error) {
        const message = getErrorMessage(result.error.value, t('settings.security.loadError'));
        if (result.response.status === 400 && message.includes('already enabled')) {
          totpState = 'enabled';
          return;
        }
        totpError = message;
        totpState = 'error';
        return;
      }

      if (!result.data) {
        totpError = t('settings.security.invalidSetup');
        totpState = 'error';
        return;
      }

      totpUri = result.data.uri;
      totpSecret = result.data.secret;
      totpQr = await QRCode.toDataURL(totpUri, {
        width: 224,
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#111827', light: '#ffffff' },
      });
      totpState = 'setup';
    } catch (error) {
      totpError = getErrorMessage(error, t('settings.security.loadError'));
      totpState = 'error';
    } finally {
      totpLoading = false;
    }
  }

  async function enableTotp(event: SubmitEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(totpCode)) {
      totpError = t('settings.security.enterCode');
      return;
    }
    if (!mfaPassword) return void (totpError = t('settings.security.missingPassword'));

    totpLoading = true;
    totpError = null;

    try {
      const result = await anchor.client.auth.mfa.totp.enable.post({
        secret: totpSecret,
        code: totpCode,
        password: mfaPassword,
      });
      if (result.error) {
        totpError = getErrorMessage(result.error.value, t('settings.security.enableError'));
        return;
      }

      totpState = 'enabled';
      mfaOptions = [...new Set([...mfaOptions, 'TOTP' as const])];
      totpUri = '';
      totpSecret = '';
      totpQr = '';
      totpCode = '';
    } catch (error) {
      totpError = getErrorMessage(error, t('settings.security.enableError'));
    } finally {
      totpLoading = false;
    }
  }

  async function copyTotpSecret() {
    try {
      await navigator.clipboard.writeText(totpSecret);
      secretCopied = true;
      setTimeout(() => (secretCopied = false), 1500);
    } catch {
      totpError = t('settings.security.copyError');
    }
  }

  async function deleteTotp() {
    if (!mfaPassword) return void (mfaError = t('settings.security.missingPassword'));
    totpDeleteLoading = true;
    mfaError = null;

    try {
      const result = await anchor.client.auth.mfa.totp.delete({ password: mfaPassword });
      if (result.error) {
        mfaError = getErrorMessage(
          result.error.value,
          t('settings.security.removeAuthenticatorError')
        );
        return;
      }

      mfaOptions = mfaOptions.filter((option) => option !== 'TOTP');
      totpState = 'idle';
      await loadTotpSetup();
    } catch (error) {
      mfaError = getErrorMessage(error, t('settings.security.removeAuthenticatorError'));
    } finally {
      totpDeleteLoading = false;
    }
  }

  function requestDeleteTotp() {
    if (!confirmTotpDelete) {
      confirmTotpDelete = true;
      confirmTotpTimer = setTimeout(() => (confirmTotpDelete = false), 5000);
      return;
    }
    clearTimeout(confirmTotpTimer);
    confirmTotpDelete = false;
    void deleteTotp();
  }

  $effect(() => {
    let tag = document.getElementById('quickcss') as HTMLStyleElement;
    if (!tag) {
      tag = document.createElement('style');
      tag.id = 'quickcss';
      document.head.appendChild(tag);
    }
    tag.textContent = css;
    localStorage.setItem('quickcss', css);
  });

  let pushError = $state<string | null>(null);
  // push failed, but notifications still arrive while the app is open
  let pushWarning = $state<string | null>(null);

  async function setPushNotifications(enabled: boolean) {
    pushError = null;
    pushWarning = null;
    if (!enabled) {
      settings.value.pushNotifications = false;
      void disablePush();
      void notificationSettings.savePreferences({ push: false });
      return;
    }

    // phones have no Notification api; their notifications come from the push service alone
    const canShow = notificationsSupported();
    if (!canShow && !pushAvailable()) {
      settings.value.pushNotifications = false;
      return;
    }

    const permission = await getNotificationPermission();
    const granted =
      !canShow || permission === 'granted' || (await requestNotificationPermission()) === 'granted';
    if (!granted) {
      settings.value.pushNotifications = false;
      return;
    }

    try {
      await enablePush();
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : t('settings.notifications.setupError');
      // without a push service, a browser still shows notifications while Novarum is open
      if (!canShow) {
        pushError = reason;
        settings.value.pushNotifications = false;
        return;
      }
      pushWarning = t('settings.notifications.openOnly', { reason });
    }

    settings.value.pushNotifications = true;
    void notificationSettings.savePreferences({ push: true });
    if (canShow) new Notification(t('settings.notifications.enabled'));
  }

  // the server decides what a push contains, so it needs to know about this one too
  function setMessagePreview(enabled: boolean) {
    settings.value.messagePreview = enabled;
    void notificationSettings.savePreferences({ messagePreview: enabled });
  }

  async function refreshAudioDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      audioDevices = {
        input: devices.filter(
          (device) =>
            device.kind === 'audioinput' &&
            device.deviceId !== 'default' &&
            device.label !== VENMIC_DEVICE_LABEL
        ),
        output: devices.filter(
          (device) => device.kind === 'audiooutput' && device.deviceId !== 'default'
        ),
        camera: devices.filter((device) => device.kind === 'videoinput' && device.deviceId),
      };
    } catch (error) {
      console.error('Error getting audio devices:', error);
    }
  }

  async function setAudioDevice(kind: 'input' | 'output' | 'camera', deviceId: string) {
    audioDeviceError = null;
    try {
      if (kind === 'input') await voice.setInputDevice(deviceId);
      else if (kind === 'output') await voice.setOutputDevice(deviceId);
      else await voice.setCameraDevice(deviceId);
      await refreshAudioDevices();
    } catch {
      audioDeviceError = {
        input: t('settings.voice.microphoneError'),
        output: t('settings.voice.outputError'),
        camera: t('settings.voice.cameraError'),
      }[kind];
    }
  }

  const timeFormats = $derived(
    (['auto', '12hr', '24hr'] as const).map((value) => ({
      value,
      label: t(`settings.languageTime.${value}`),
      example: t(`settings.languageTime.${value}Example`),
    }))
  );

  const pages = $derived([
    { id: 'account', group: t('settings.nav.you'), title: t('settings.nav.account'), icon: User },
    {
      id: 'security',
      group: t('settings.nav.you'),
      title: t('settings.nav.security'),
      icon: ShieldCheck,
    },
    {
      id: 'devices',
      group: t('settings.nav.you'),
      title: t('settings.nav.devices'),
      icon: Smartphone,
    },
    {
      id: 'appearance',
      group: t('settings.nav.app'),
      title: t('settings.nav.appearance'),
      icon: Palette,
    },
    {
      id: 'notifications',
      group: t('settings.nav.app'),
      title: t('settings.nav.notifications'),
      icon: Bell,
    },
    { id: 'voice', group: t('settings.nav.app'), title: t('settings.nav.voice'), icon: Volume2 },
    {
      id: 'langt',
      group: t('settings.nav.app'),
      title: t('settings.languageTime.title'),
      icon: Languages,
    },
    ...(launchPrefs
      ? [
          {
            id: 'desktop',
            group: t('settings.nav.thisComputer'),
            title: t('settings.nav.desktop'),
            icon: Monitor,
          },
        ]
      : []),
  ]);
  // on phones the nav is a sideways strip, so keep the open page in view
  $effect(() => {
    document
      .querySelector(`[data-page="${activeTab}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  const navGroups = $derived(
    [...new Set(pages.map((p) => p.group))].map((label) => ({
      label,
      pages: pages.filter((p) => p.group === label),
    }))
  );

  function requestLogout() {
    if (!confirmLogout) {
      confirmLogout = true;
      confirmLogoutTimer = setTimeout(() => (confirmLogout = false), 5000);
      return;
    }
    clearTimeout(confirmLogoutTimer);
    confirmLogout = false;
    void logout();
  }
</script>

{#snippet head(title: string, description: string)}
  <header class="mb-8">
    <h2 class="text-3xl font-semibold">{title}</h2>
    <p class="mt-1 text-sm text-muted-foreground">{description}</p>
  </header>
{/snippet}

{#snippet colorButton(label: string, color: string)}
  <span class="sr-only">{label}</span>
  <span class="size-4 rounded-full border border-black/15" style:background-color={color}></span>
  <span class="font-mono text-xs">{color.toUpperCase()}</span>
{/snippet}

<Dialog.Root bind:open>
  <Dialog.Content
    class="top-0 left-0 h-dvh max-h-dvh w-full max-w-none translate-x-0 translate-y-0 grid-cols-1 gap-0 overflow-hidden rounded-none bg-background p-0 sm:top-1/2 sm:rounded-3xl sm:left-1/2 sm:h-auto sm:max-h-[calc(100dvh-1rem)] sm:max-w-4xl sm:-translate-x-1/2 sm:-translate-y-1/2"
  >
    <Dialog.Header class="sr-only">
      <Dialog.Title>{t('settings.nav.title')}</Dialog.Title>
      <Dialog.Description>{t('settings.nav.description')}</Dialog.Description>
    </Dialog.Header>

    <Tabs.Root
      bind:value={activeTab}
      orientation="vertical"
      class="flex h-dvh min-w-0 flex-col gap-0 sm:h-[min(680px,88vh)] sm:flex-row"
    >
      <nav
        class="flex min-w-0 shrink-0 flex-col gap-1 border-b bg-sidebar p-2 pr-12 sm:w-60 sm:pr-3 sm:gap-3 sm:border-r sm:border-b-0 sm:p-3"
      >
        <div class="hidden items-center gap-3 px-2 py-2 sm:flex">
          <div
            class="size-10 shrink-0 overflow-hidden rounded-icon"
            style:background-color={savedAvatarColor}
          >
            <Avatar
              src={session.user?.avatarUrl}
              name={session.user?.displayName || session.user?.username || '?'}
              class="size-full bg-transparent! text-white!"
            />
          </div>
          <div class="min-w-0">
            <p class="truncate text-sm font-medium">
              {session.user?.displayName || session.user?.username || t('settings.nav.you')}
            </p>
            <p class="truncate text-xs text-muted-foreground">
              {session.user?.handle || `@${session.user?.username ?? 'you'}`}
            </p>
          </div>
        </div>

        <div
          class="flex gap-3 overflow-x-auto sm:flex-1 sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto"
        >
          {#each navGroups as group (group.label)}
            <div class="flex shrink-0 flex-col gap-0.5">
              <p class="hidden px-2 pb-1 text-xs text-muted-foreground sm:block">{group.label}</p>
              <Tabs.List
                class="flex h-auto w-full flex-row! gap-0.5 bg-transparent p-0 sm:flex-col!"
              >
                {#each group.pages as page (page.id)}
                  <Tabs.Trigger
                    value={page.id}
                    data-page={page.id}
                    class="min-h-9 shrink-0 justify-start gap-2.5 rounded-full border-0 px-3 py-1.5 text-muted-foreground hover:text-foreground data-active:bg-background! dark:data-active:bg-primary/40! data-active:text-foreground data-active:[&>svg]:text-link focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 sm:w-full"
                  >
                    <page.icon class="size-4" />
                    {page.title}
                  </Tabs.Trigger>
                {/each}
              </Tabs.List>
            </div>
          {/each}
        </div>

        <a
          href="https://novarum.me/donate"
          target="_blank"
          rel="noopener noreferrer"
          class="group hidden items-center gap-3 rounded-xl bg-primary/15 p-2.5 transition-all duration-300 ease-standard outline-none hover:rounded-4xl hover:bg-primary/25 focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97] sm:flex dark:bg-primary/30 dark:hover:bg-primary/45"
        >
          <span class="grid size-10 shrink-0 place-items-center *:col-start-1 *:row-start-1">
            <span
              class="shape-cookie size-full bg-primary transition-transform duration-500 ease-standard group-hover:rotate-180 motion-reduce:transition-none"
            ></span>
            <Heart
              class="z-10 size-4 fill-current text-primary-foreground transition-transform duration-300 ease-standard group-hover:scale-125"
            />
          </span>
          <span class="min-w-0">
            <span class="block text-sm font-semibold">{t('settings.nav.donate')}</span>
            <span class="block text-xs text-muted-foreground">{t('settings.nav.donateHint')}</span>
          </span>
        </a>
        <Button
          variant="destructive"
          class="hidden w-full sm:inline-flex"
          disabled={logoutLoading}
          onclick={requestLogout}
        >
          <LogOut class="size-4" />
          {confirmLogout ? t('settings.nav.logOutConfirm') : t('settings.nav.logOut')}
        </Button>
        <div
          class="hidden flex-wrap items-baseline justify-between gap-x-2 px-1 text-[10px] text-muted-foreground sm:flex"
        >
          <p>
            {t('settings.nav.versions', {
              version: frontendVersion,
              anchor: anchorVersion ?? t('settings.nav.unknown'),
            })}
          </p>
          {#if desktopVersion}<p>
              {t('settings.nav.desktopVersion', { version: desktopVersion })}
            </p>{/if}
          <a
            href={`https://github.com/novarumsocial/novarum/commit/${gitCommit}`}
            class="w-fit font-mono underline">{gitCommit}</a
          >
        </div>
      </nav>

      <div class="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-8">
        <div class="mx-auto max-w-xl">
          <Tabs.Content value="account" class="space-y-6 outline-none">
            {@render head(t('settings.nav.account'), t('settings.account.description'))}

            <section class="overflow-hidden rounded-2xl bg-card">
              <div
                class="group relative h-28 overflow-hidden sm:h-32"
                style:background={`linear-gradient(125deg, ${selectedAvatarColor}, color-mix(in srgb, ${selectedAvatarColor} 35%, var(--background)))`}
              >
                {#if session.user?.bannerUrl}
                  <AnimatedImage
                    src={session.user.bannerUrl}
                    alt={t('settings.account.bannerAlt')}
                    class="size-full"
                    focused={false}
                    fit="cover"
                  />
                {/if}
                <input
                  bind:this={bannerInput}
                  type="file"
                  accept="image/gif,image/jpeg,image/png,image/webp"
                  class="hidden"
                  onchange={(event) => selectMedia(event, 'banner')}
                />
                <button
                  type="button"
                  aria-label={t('settings.account.changeBannerLabel')}
                  class="absolute inset-0 flex cursor-pointer items-center justify-center bg-black/0 text-white transition-colors hover:bg-black/45 focus-visible:bg-black/45 focus-visible:outline-none disabled:cursor-wait"
                  disabled={mediaLoading !== null}
                  onclick={() => bannerInput.click()}
                >
                  <span
                    class="flex items-center gap-2 text-xs font-medium opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                    class:opacity-100={mediaLoading === 'banner'}
                  >
                    <Camera class="size-4" />
                    {mediaLoading === 'banner'
                      ? t('settings.account.uploading')
                      : t('settings.account.changeBanner')}
                  </span>
                </button>
              </div>

              <div class="flex items-end gap-4 px-4 pb-4">
                <input
                  bind:this={avatarInput}
                  type="file"
                  accept="image/gif,image/jpeg,image/png,image/webp"
                  class="hidden"
                  onchange={(event) => selectMedia(event, 'avatar')}
                />
                <div
                  class="group relative -mt-10 size-20 shrink-0 overflow-hidden rounded-icon border-4 border-card"
                  style:background-color={selectedAvatarColor}
                >
                  <Avatar
                    src={session.user?.avatarUrl}
                    name={session.user?.displayName || session.user?.username || '?'}
                    class="size-full bg-transparent! text-2xl text-white!"
                  />
                  <button
                    type="button"
                    aria-label={t('settings.account.changeAvatarLabel')}
                    class="absolute inset-0 flex cursor-pointer items-center justify-center bg-black/0 text-white transition-colors hover:bg-black/55 focus-visible:bg-black/55 focus-visible:outline-none disabled:cursor-wait"
                    disabled={mediaLoading !== null}
                    onclick={() => avatarInput.click()}
                  >
                    <Camera
                      class="size-5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                    />
                  </button>
                </div>
                <div class="min-w-0 flex-1 pt-3">
                  <p class="truncate text-base font-semibold">
                    {session.user?.displayName ||
                      session.user?.username ||
                      t('settings.account.yourProfile')}
                  </p>
                  <p class="truncate text-xs text-muted-foreground">
                    {session.user?.handle || `@${session.user?.username ?? 'you'}`}
                  </p>
                </div>
              </div>
              {#if mediaError}
                <p class="px-4 pb-3 text-xs text-destructive">{mediaError}</p>
              {/if}
            </section>

            <SettingsGroup title={t('settings.account.aboutMe')}>
              <div>
                <textarea
                  id="about"
                  bind:value={about}
                  maxlength="512"
                  rows="4"
                  placeholder={t('settings.account.aboutPlaceholder')}
                  class="block w-full resize-none bg-transparent px-4 py-3.5 text-sm leading-relaxed outline-none placeholder:text-muted-foreground/60"
                  oninput={() => (aboutSaved = false)}></textarea>
                <div class="flex items-center justify-between gap-3 px-4 pb-3">
                  <p class="text-xs text-destructive">
                    {aboutError ?? ''}
                    <span class="text-muted-foreground"
                      >{aboutError ? '' : `${about.length}/512`}</span
                    >
                  </p>
                  <Button size="sm" disabled={aboutLoading} onclick={saveAbout}>
                    {aboutLoading
                      ? t('settings.account.saving')
                      : aboutSaved
                        ? t('settings.account.saved')
                        : t('settings.account.saveAbout')}
                  </Button>
                </div>
              </div>
            </SettingsGroup>

            <SettingsGroup
              title={t('settings.account.colors')}
              description={t('settings.account.colorsDescription')}
            >
              <SettingsRow
                title={t('settings.account.avatarColor')}
                description={t('settings.account.avatarColorDescription')}
              >
                <Popover.Root bind:open={avatarColorOpen}>
                  <Popover.Trigger>
                    {#snippet child({ props })}
                      <Button {...props} variant="outline" size="sm" class="gap-2">
                        {@render colorButton(
                          t('settings.account.changeAvatarColor'),
                          selectedAvatarColor
                        )}
                      </Button>
                    {/snippet}
                  </Popover.Trigger>
                  <Popover.Content align="end" class="w-auto overflow-hidden p-0">
                    <ColorPicker.Root
                      bind:value={selectedAvatarColor}
                      formats={['hex']}
                      class="w-[min(350px,calc(100vw-3rem))] rounded-none border-0 shadow-none"
                    />
                    {@render colorActions(() => (avatarColorOpen = false))}
                  </Popover.Content>
                </Popover.Root>
              </SettingsRow>
              <SettingsRow
                title={t('settings.account.speakingRing')}
                description={t('settings.account.speakingRingDescription')}
              >
                <Popover.Root bind:open={speakingRingOpen}>
                  <Popover.Trigger>
                    {#snippet child({ props })}
                      <Button {...props} variant="outline" size="sm" class="gap-2">
                        {@render colorButton(
                          t('settings.account.changeSpeakingRingColor'),
                          selectedSpeakingRing
                        )}
                      </Button>
                    {/snippet}
                  </Popover.Trigger>
                  <Popover.Content align="end" class="w-auto overflow-hidden p-0">
                    <ColorPicker.Root
                      bind:value={selectedSpeakingRing}
                      formats={['hex']}
                      class="w-[min(350px,calc(100vw-3rem))] rounded-none border-0 shadow-none"
                    />
                    {@render colorActions(() => (speakingRingOpen = false))}
                  </Popover.Content>
                </Popover.Root>
              </SettingsRow>
            </SettingsGroup>

            <SettingsGroup title={t('settings.account.signInDetails')}>
              <SettingsRow title={t('settings.account.displayName')}>
                <span class="block max-w-48 truncate text-sm text-muted-foreground"
                  >{displayName}</span
                >
              </SettingsRow>
              <SettingsRow
                title={t('settings.account.emailAddress')}
                description={t('settings.account.emailAddressDescription')}
              >
                <span class="block max-w-48 truncate text-sm text-muted-foreground">{email}</span>
              </SettingsRow>
            </SettingsGroup>

            <div class="sm:hidden">
              <SettingsGroup title={t('settings.account.session')}>
                <SettingsRow
                  title={t('settings.nav.logOut')}
                  description={t('settings.account.logOutDescription')}
                >
                  <Button variant="destructive" size="sm" disabled={logoutLoading} onclick={logout}>
                    <LogOut class="size-3.5" />
                    {t('settings.nav.logOut')}
                  </Button>
                </SettingsRow>
              </SettingsGroup>
            </div>
          </Tabs.Content>

          <Tabs.Content value="security" class="space-y-6 outline-none">
            {@render head(t('settings.nav.security'), t('settings.security.description'))}

            <SettingsGroup title={t('settings.security.privacy')}>
              <SettingsRow
                title={t('settings.security.showOnlineStatus')}
                description={t('settings.security.showOnlineStatusDescription')}
                id="online-status"
              >
                <Switch id="online-status" bind:checked={settings.value.showOnlineStatus} />
              </SettingsRow>
            </SettingsGroup>

            <SettingsSso onPasswordless={(value) => (passwordless = value)} />

            {#if passwordless}
              <p class="text-xs text-muted-foreground">
                {t('settings.security.ssoManaged')}
              </p>
            {:else if mfaLoading && !mfaLoaded}
              <LoaderCircle class="size-4 animate-spin text-muted-foreground" />
              <span class="text-xs text-muted-foreground">{t('settings.security.checkingMfa')}</span
              >
            {:else if !mfaLoaded}
              <div class="min-w-0">
                <p class="text-sm font-medium">{t('settings.security.mfaUnavailable')}</p>
                <p class="mt-1 text-xs text-destructive">
                  {mfaError ?? t('settings.security.loadError')}
                </p>
              </div>
              <Button variant="outline" size="xs" onclick={loadMfaStatus}
                >{t('settings.security.tryAgain')}</Button
              >
            {:else}
              <SettingsGroup
                title={t('settings.security.twoStep')}
                description={t('settings.security.twoStepDescription')}
              >
                <div class="grid gap-1.5 px-4 py-3">
                  <Label for="mfa-password">{t('settings.security.currentPassword')}</Label>
                  <Input
                    id="mfa-password"
                    type="password"
                    autocomplete="current-password"
                    bind:value={mfaPassword}
                    class="h-9"
                  />
                  <p class="text-xs text-muted-foreground">
                    {t('settings.security.currentPasswordHint')}
                  </p>
                </div>
                <div class="flex items-center justify-between gap-4 px-4 py-3">
                  <div class="flex min-w-0 items-start gap-3">
                    <div
                      class={cn(
                        'flex size-8 shrink-0 items-center justify-center',
                        mfaOptions.includes('EMAIL')
                          ? 'bg-success/15 text-success'
                          : 'bg-muted text-muted-foreground'
                      )}
                    >
                      <Mail class="size-4" />
                    </div>
                    <div class="min-w-0">
                      <Label for="email-mfa" class="text-sm font-medium"
                        >{t('settings.security.emailCodes')}</Label
                      >
                      <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                        {t('settings.security.emailCodesDescription')}
                      </p>
                    </div>
                  </div>
                  <Switch
                    id="email-mfa"
                    checked={mfaOptions.includes('EMAIL')}
                    disabled={emailMfaLoading}
                    aria-label={t('settings.security.enableEmailMfa')}
                    onCheckedChange={toggleEmailMfa}
                  />
                </div>

                {#if totpLoading && totpState === 'idle'}
                  <div class="flex min-h-20 items-center justify-center gap-2 px-4 py-4">
                    <LoaderCircle class="size-4 animate-spin text-muted-foreground" />
                    <span class="text-xs text-muted-foreground"
                      >{t('settings.security.preparing')}</span
                    >
                  </div>
                {:else if totpState === 'enabled'}
                  <div class="flex items-center justify-between gap-4 px-4 py-3">
                    <div class="flex min-w-0 items-start gap-3">
                      <div
                        class={cn(
                          'flex size-8 shrink-0 items-center justify-center',
                          mfaOptions.includes('TOTP')
                            ? 'bg-success/15 text-success'
                            : 'bg-muted text-muted-foreground'
                        )}
                      >
                        <ShieldCheck class="size-4" />
                      </div>
                      <div class="min-w-0">
                        <p class="text-sm font-medium">{t('settings.security.authenticatorApp')}</p>
                        <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                          {t('settings.security.authenticatorDescription')}
                        </p>
                      </div>
                    </div>
                    <div class="flex shrink-0 items-center gap-4">
                      <Button
                        variant="outline"
                        size="icon-xs"
                        class={confirmTotpDelete
                          ? 'border-destructive text-destructive hover:bg-destructive hover:text-destructive-foreground'
                          : ''}
                        disabled={totpMfaLoading || totpDeleteLoading}
                        onclick={requestDeleteTotp}
                      >
                        {#if totpDeleteLoading}
                          <LoaderCircle class="size-3.5 animate-spin" />
                        {:else if confirmTotpDelete}
                          <Trash2 class="size-3.5" /> ?
                        {:else}
                          <Trash2 class="size-3.5" />
                        {/if}
                      </Button>
                      <Switch
                        checked={mfaOptions.includes('TOTP')}
                        disabled={totpMfaLoading || totpDeleteLoading}
                        aria-label={t('settings.security.enableAuthenticatorMfa')}
                        onCheckedChange={toggleTotpMfa}
                      />
                    </div>
                  </div>
                {:else if totpState === 'setup'}
                  <div class="space-y-4 px-4 py-4">
                    <div class="flex items-center gap-2">
                      <Smartphone class="size-4" />
                      <p class="text-sm font-medium">{t('settings.security.setupTitle')}</p>
                    </div>

                    <div class="grid items-center gap-4 sm:grid-cols-[auto_1fr]">
                      <div class="mx-auto bg-white p-2 shadow-sm sm:mx-0">
                        <img
                          src={totpQr}
                          alt={t('settings.security.qrAlt')}
                          class="size-40 not-hover:blur-xs transition not-hover:blur-none"
                        />
                      </div>

                      <div class="min-w-0 space-y-2">
                        <div>
                          <p class="text-xs font-medium">{t('settings.security.cantScan')}</p>
                          <p class="text-[11px] text-muted-foreground">
                            {t('settings.security.cantScanHint')}
                          </p>
                        </div>
                        <div
                          class="flex items-stretch overflow-hidden rounded-lg border bg-muted/40"
                        >
                          <code
                            class="min-w-0 flex-1 break-all px-2.5 py-2 font-mono text-[11px] not-hover:blur-xs transition blur-none"
                          >
                            {totpSecret}
                          </code>
                          <Button
                            variant="ghost"
                            size="icon"
                            class="h-auto border-l"
                            aria-label={t('settings.security.copySetupKey')}
                            onclick={copyTotpSecret}
                          >
                            {#if secretCopied}
                              <Check class="size-3.5" />
                            {:else}
                              <Copy class="size-3.5" />
                            {/if}
                          </Button>
                        </div>
                      </div>
                    </div>

                    <form class="space-y-2" onsubmit={enableTotp}>
                      <div class="grid gap-1.5">
                        <Label for="totp-code">{t('settings.security.verificationCode')}</Label>
                        <div class="flex gap-2">
                          <Input
                            id="totp-code"
                            bind:value={totpCode}
                            inputmode="numeric"
                            autocomplete="one-time-code"
                            maxlength={6}
                            placeholder="000000"
                            class="h-9 font-mono text-base tracking-[0.3em]"
                            aria-invalid={Boolean(totpError)}
                            autofocus
                          />
                          <Button type="submit" class="h-9" disabled={totpLoading}>
                            {#if totpLoading}
                              <LoaderCircle class="size-4 animate-spin" />
                            {/if}
                            {t('settings.security.enableMfa')}
                          </Button>
                        </div>
                      </div>
                      <p class="min-h-4 text-xs text-destructive" aria-live="polite">
                        {totpError ?? ''}
                      </p>
                    </form>
                  </div>
                {:else}
                  <div class="flex items-center justify-between gap-4 px-4 py-3">
                    <div class="min-w-0">
                      <p class="text-sm font-medium">{t('settings.security.authenticatorApp')}</p>
                      <p class="mt-0.5 text-xs text-destructive">
                        {totpError ?? t('settings.security.setupUnavailable')}
                      </p>
                    </div>
                    <Button variant="outline" size="xs" onclick={loadTotpSetup}
                      >{t('settings.security.tryAgain')}</Button
                    >
                  </div>
                {/if}

                {#if mfaError}
                  <p class="px-4 py-2 text-xs text-destructive" aria-live="polite">{mfaError}</p>
                {/if}
              </SettingsGroup>
            {/if}
          </Tabs.Content>

          <Tabs.Content value="devices" class="space-y-6 outline-none">
            {@render head(t('settings.nav.devices'), t('settings.devices.description'))}
            <SettingsDevices onOpenNotifications={() => (activeTab = 'notifications')} />
          </Tabs.Content>

          <Tabs.Content value="appearance" class="space-y-6 outline-none">
            {@render head(t('settings.nav.appearance'), t('settings.appearance.description'))}

            <SettingsGroup title={t('settings.appearance.theme')}>
              <SettingsRow
                title={t('settings.appearance.darkMode')}
                description={t('settings.appearance.darkModeDescription')}
                id="dark-mode"
              >
                <Switch id="dark-mode" bind:checked={settings.value.darkMode} />
              </SettingsRow>
              <SettingsRow
                title={t('settings.appearance.accentColor')}
                description={t('settings.appearance.accentColorDescription')}
                stacked
              >
                <AccentPicker />
              </SettingsRow>
              <SettingsRow
                title={t('settings.appearance.roundIcons')}
                description={t('settings.appearance.fullCirclesDescription')}
                id="circle-icons"
              >
                <Switch id="circle-icons" bind:checked={settings.value.circleIcons} />
              </SettingsRow>
              {#if settings.value.circleIcons}
                <SettingsRow
                  title={t('settings.appearance.keepSquaredGuildIcons')}
                  description={t('settings.appearance.keepSquaredGuildIconsDescription')}
                  id="keep-squared-guild-icons"
                >
                  <Switch
                    id="keep-squared-guild-icons"
                    bind:checked={settings.value.keepSquaredGuildIcons}
                  />
                </SettingsRow>
              {/if}
            </SettingsGroup>

            <SettingsGroup title={t('settings.appearance.layout')}>
              <SettingsRow
                title={t('settings.appearance.showMemberList')}
                description={t('settings.appearance.showMemberListDescription')}
                id="member-list"
              >
                <Switch id="member-list" bind:checked={settings.value.showMemberList} />
              </SettingsRow>
              <SettingsRow
                title={t('settings.appearance.sidebarDirection')}
                description={t('settings.appearance.sidebarDirectionDescription')}
                stacked
                id="sidebar-direction"
              >
                <Select.Root
                  type="single"
                  value={settings.value.sidebarDirection}
                  onValueChange={(value) =>
                    (settings.value.sidebarDirection = value as SidebarDirection)}
                >
                  <Select.Trigger id="sidebar-direction" class="w-full">
                    {t(`settings.appearance.sidebar.${settings.value.sidebarDirection}`)}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="top">{t('settings.appearance.sidebar.top')}</Select.Item>
                    <Select.Item value="left">{t('settings.appearance.sidebar.left')}</Select.Item>
                  </Select.Content>
                </Select.Root>
              </SettingsRow>
              <SettingsRow
                title={t('settings.appearance.compactMode')}
                description={t('settings.appearance.compactModeDescription')}
                id="compact-mode"
              >
                <Switch id="compact-mode" bind:checked={settings.value.compactMode} disabled />
              </SettingsRow>
            </SettingsGroup>

            <SettingsGroup
              title={t('settings.appearance.customCss')}
              description={t('settings.appearance.customCssDescription')}
            >
              <textarea
                bind:value={css}
                aria-label={t('settings.appearance.customCss')}
                spellcheck="false"
                class="min-h-56 w-full resize-y bg-transparent p-4 font-mono text-xs outline-none"
              ></textarea>
            </SettingsGroup>
          </Tabs.Content>

          <Tabs.Content value="notifications" class="space-y-6 outline-none">
            {@render head(t('settings.nav.notifications'), t('settings.notifications.description'))}

            <SettingsGroup title={t('settings.notifications.alerts')}>
              <SettingsRow
                title={t('settings.notifications.pushNotifications')}
                description={t('settings.notifications.pushNotificationsDescription')}
                id="push"
              >
                <Switch
                  id="push"
                  checked={settings.value.pushNotifications}
                  onCheckedChange={setPushNotifications}
                />
              </SettingsRow>
              <SettingsRow
                title={t('settings.notifications.messagePreview')}
                description={t('settings.notifications.messagePreviewDescription')}
                id="preview"
              >
                <Switch
                  id="preview"
                  checked={settings.value.messagePreview}
                  onCheckedChange={setMessagePreview}
                />
              </SettingsRow>
              {#if pushWarning}
                <p class="px-4 py-2 text-xs text-warning" aria-live="polite">{pushWarning}</p>
              {/if}
              {#if pushError}
                <p class="px-4 py-2 text-xs text-destructive" aria-live="polite">{pushError}</p>
              {/if}
            </SettingsGroup>

            <SettingsGroup title={t('settings.notifications.sound')}>
              <SettingsRow
                title={t('settings.notifications.mentionSound')}
                description={t('settings.notifications.mentionSoundDescription')}
                id="mention-sound"
              >
                <Switch id="mention-sound" bind:checked={settings.value.mentionSound} />
              </SettingsRow>
              <SettingsRow
                title={t('settings.notifications.volume')}
                stacked
                id="notification-volume"
              >
                <Slider
                  type="single"
                  min={0}
                  max={1}
                  step={0.01}
                  value={settings.value.notificationVolume}
                  onValueCommit={(v) => {
                    settings.value.notificationVolume = v;
                    notificationSound();
                  }}
                />
              </SettingsRow>
            </SettingsGroup>
          </Tabs.Content>

          <Tabs.Content value="voice" class="space-y-6 outline-none">
            {@render head(t('settings.nav.voice'), t('settings.voice.description'))}

            <SettingsGroup title={t('settings.voice.devices')}>
              <SettingsRow title={t('settings.voice.microphone')} stacked id="input-device">
                <Select.Root
                  type="single"
                  value={settings.value.voiceInputDeviceId}
                  onValueChange={(value) => setAudioDevice('input', value)}
                >
                  <Select.Trigger id="input-device" class="w-full">
                    {settings.value.voiceInputDeviceId === 'default'
                      ? t('settings.voice.defaultMicrophone')
                      : (audioDevices.input.find(
                          (d) => d.deviceId === settings.value.voiceInputDeviceId
                        )?.label ?? t('settings.voice.unknownMicrophone'))}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="default"
                      >{t('settings.voice.defaultMicrophone')}</Select.Item
                    >
                    {#each audioDevices.input as device, index}
                      <Select.Item value={device.deviceId}>
                        {device.label ||
                          t('settings.voice.microphoneNumber', { number: index + 1 })}
                      </Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </SettingsRow>
              <SettingsRow title={t('settings.voice.speakers')} stacked id="output-device">
                <Select.Root
                  type="single"
                  value={settings.value.voiceOutputDeviceId}
                  onValueChange={(value) => setAudioDevice('output', value)}
                >
                  <Select.Trigger id="output-device" class="w-full">
                    {settings.value.voiceOutputDeviceId === 'default'
                      ? t('settings.voice.defaultOutput')
                      : (audioDevices.output.find(
                          (d) => d.deviceId === settings.value.voiceOutputDeviceId
                        )?.label ?? t('settings.voice.unknownOutput'))}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="default">{t('settings.voice.defaultOutput')}</Select.Item>
                    {#each audioDevices.output as device, index}
                      <Select.Item value={device.deviceId}>
                        {device.label || t('settings.voice.outputNumber', { number: index + 1 })}
                      </Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </SettingsRow>
              <SettingsRow title={t('settings.voice.camera')} stacked id="camera-device">
                <Select.Root
                  type="single"
                  value={settings.value.videoInputDeviceId}
                  onValueChange={(value) => setAudioDevice('camera', value)}
                >
                  <Select.Trigger id="camera-device" class="w-full">
                    {settings.value.videoInputDeviceId === 'default'
                      ? t('settings.voice.defaultCamera')
                      : (audioDevices.camera.find(
                          (d) => d.deviceId === settings.value.videoInputDeviceId
                        )?.label ?? t('settings.voice.unknownCamera'))}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="default">{t('settings.voice.defaultCamera')}</Select.Item>
                    {#each audioDevices.camera as device, index}
                      <Select.Item value={device.deviceId}>
                        {device.label || t('settings.voice.cameraNumber', { number: index + 1 })}
                      </Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </SettingsRow>
              {#if audioDeviceError}
                <p class="px-4 py-2 text-xs text-destructive" aria-live="polite">
                  {audioDeviceError}
                </p>
              {/if}
            </SettingsGroup>

            <SettingsGroup title={t('settings.voice.processing')}>
              <SettingsRow
                title={t('settings.voice.echoCancellation')}
                description={t('settings.voice.echoCancellationDescription')}
                id="echo"
              >
                <Switch
                  id="echo"
                  checked={settings.value.voiceEchoCancellation}
                  onCheckedChange={(enabled) => voice.setEchoCancellation(enabled)}
                />
              </SettingsRow>
              <SettingsRow
                title={t('settings.voice.autoGainControl')}
                description={t('settings.voice.autoGainControlDescription')}
                id="agc"
              >
                <Switch
                  id="agc"
                  checked={settings.value.voiceAutoGainControl}
                  onCheckedChange={(enabled) => voice.setAutoGainControl(enabled)}
                />
              </SettingsRow>
              <SettingsRow
                title={t('settings.voice.noiseSuppression')}
                description={t('settings.voice.noiseSuppressionDescription')}
                id="noise"
              >
                <Switch
                  id="noise"
                  checked={settings.value.noiseCancellation}
                  disabled={voice.audioLoopbackTesting}
                  onCheckedChange={(enabled) => voice.setNoiseCancellation(enabled)}
                />
              </SettingsRow>
              <SettingsRow
                title={t('settings.voice.noiseModel')}
                description={t('settings.voice.noiseModelDescription')}
                id="noise-model"
              >
                <Select.Root
                  type="single"
                  value={settings.value.noiseSuppressionModel}
                  onValueChange={(model) =>
                    voice.setNoiseSuppressionModel(model as NoiseSuppressionModel)}
                >
                  <Select.Trigger
                    id="noise-model"
                    class="w-40"
                    disabled={voice.audioLoopbackTesting}
                  >
                    {noiseModelLabels[settings.value.noiseSuppressionModel]}
                  </Select.Trigger>
                  <Select.Content>
                    {#each Object.entries(noiseModelLabels) as [value, label]}
                      <Select.Item {value}>{label}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </SettingsRow>
              {#if settings.value.noiseSuppressionModel === 'deepfilternet'}
                <SettingsRow
                  title={t('settings.voice.automaticStrength')}
                  description={t('settings.voice.automaticStrengthDescription')}
                  id="noise-auto"
                >
                  <Switch
                    id="noise-auto"
                    checked={settings.value.noiseSuppressionAuto}
                    onCheckedChange={(auto) => voice.setNoiseSuppressionAuto(auto)}
                  />
                </SettingsRow>
                {#if !settings.value.noiseSuppressionAuto}
                  <SettingsRow
                    title={t('settings.voice.noiseStrength')}
                    description={t('settings.voice.noiseStrengthDescription')}
                    stacked
                    id="noise-level"
                  >
                    <Slider
                      type="single"
                      min={0}
                      max={60}
                      step={1}
                      value={settings.value.noiseSuppressionLevel}
                      onValueChange={(level) => voice.setNoiseSuppressionLevel(level)}
                    />
                  </SettingsRow>
                {/if}
              {/if}
              <SettingsRow
                title={t('settings.voice.micTest')}
                description={t('settings.voice.micTestDescription')}
                stacked
                id="mic-test"
              >
                <MicTest {voice} />
              </SettingsRow>
            </SettingsGroup>

            <SettingsGroup title={t('settings.voice.screenSharing')}>
              <SettingsRow
                title={t('settings.voice.shareSystemAudio')}
                description={t('settings.voice.shareSystemAudioDescription')}
                id="system-audio"
              >
                <Switch
                  id="system-audio"
                  checked={settings.value.screenShareSystemAudio}
                  onCheckedChange={(enabled) => voice.setScreenShareSystemAudio(enabled)}
                />
              </SettingsRow>
              <SettingsRow
                title={t('settings.voice.quality')}
                description={t('settings.voice.qualityDescription')}
                stacked
                id="screen-share-quality"
              >
                <ScreenShareQuality {voice} />
              </SettingsRow>
            </SettingsGroup>

            <SettingsGroup title={t('settings.voice.soundEffects')}>
              <SettingsRow
                title={t('settings.voice.othersSounds')}
                description={t('settings.voice.othersSoundsDescription')}
                id="others-call-sounds"
              >
                <Switch id="others-call-sounds" bind:checked={settings.value.othersCallSounds} />
              </SettingsRow>
            </SettingsGroup>
          </Tabs.Content>

          <Tabs.Content value="langt" class="space-y-6 outline-none">
            {@render head(t('settings.languageTime.title'), t('settings.languageTime.description'))}

            <SettingsGroup title={t('settings.languageTime.language')}>
              <SettingsRow title={t('settings.languageTime.displayLanguage')} stacked id="language">
                <Select.Root
                  type="single"
                  value={settings.value.language}
                  onValueChange={(value) => (settings.value.language = value)}
                >
                  <Select.Trigger id="language" class="w-full">
                    {languageOptions.find((l) => l.value === settings.value.language)?.label ??
                      t('settings.languageTime.selectLanguage')}
                  </Select.Trigger>
                  <Select.Content>
                    {#each languageOptions as lang}
                      <Select.Item value={lang.value}>{lang.label}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
                <a
                  href="https://hosted.weblate.org/engage/novarum/"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="mt-2.5 block w-fit text-xs text-link hover:underline"
                  >{t('settings.languageTime.helpTranslate')}</a
                >
              </SettingsRow>
            </SettingsGroup>

            <SettingsGroup title={t('settings.languageTime.timeFormat')}>
              <RadioGroup.Root
                value={settings.value.timeFormat}
                onValueChange={(value) => (settings.value.timeFormat = value as TimeFormat)}
                class="gap-0 divide-y"
              >
                {#each timeFormats as format (format.value)}
                  <Label
                    for={`time-${format.value}`}
                    class="flex cursor-pointer items-center justify-between gap-4 px-4 py-3"
                  >
                    <span>
                      <span class="block text-sm font-medium">{format.label}</span>
                      <span class="mt-0.5 block text-xs font-normal text-muted-foreground"
                        >{format.example}</span
                      >
                    </span>
                    <RadioGroup.Item value={format.value} id={`time-${format.value}`} />
                  </Label>
                {/each}
              </RadioGroup.Root>
            </SettingsGroup>
          </Tabs.Content>

          {#if launchPrefs}
            <Tabs.Content value="desktop" class="space-y-6 outline-none">
              {@render head(t('settings.nav.desktop'), t('settings.desktop.description'))}

              <SettingsGroup title={t('settings.desktop.startup')}>
                <SettingsRow
                  title={t('settings.desktop.launchAtStartup')}
                  description={t('settings.desktop.launchAtStartupDescription')}
                  id="auto-launch"
                >
                  <Switch
                    id="auto-launch"
                    checked={launchPrefs.autoLaunch}
                    onCheckedChange={(autoLaunch) => setLaunchPref({ autoLaunch })}
                  />
                </SettingsRow>
                <SettingsRow
                  title={t('settings.desktop.startInBackground')}
                  description={t('settings.desktop.startInBackgroundDescription')}
                  id="start-hidden"
                >
                  <Switch
                    id="start-hidden"
                    checked={launchPrefs.startHidden}
                    disabled={!launchPrefs.autoLaunch}
                    onCheckedChange={(startHidden) => setLaunchPref({ startHidden })}
                  />
                </SettingsRow>
              </SettingsGroup>

              <SettingsGroup title={t('settings.nav.updates')}>
                <SettingsRow
                  title={t('settings.desktop.updateAutomatically')}
                  description={t('settings.desktop.updateAutomaticallyDescription')}
                  id="auto-update"
                >
                  <Switch
                    id="auto-update"
                    checked={launchPrefs.autoUpdate}
                    onCheckedChange={(autoUpdate) => setLaunchPref({ autoUpdate })}
                  />
                </SettingsRow>
                <SettingsRow
                  title={t('settings.desktop.version', { version: desktopVersion ?? '' })}
                  description={updateMessage}
                >
                  {#if update?.status === 'downloaded'}
                    <Button size="sm" onclick={() => window.electron!.installUpdate()}>
                      <RotateCw class="size-3.5" />
                      {t('settings.desktop.restartToUpdate')}
                    </Button>
                  {:else if update?.status === 'available'}
                    <Button size="sm" onclick={() => window.electron!.downloadUpdate()}>
                      <Download class="size-3.5" />
                      {t('settings.desktop.downloadUpdate')}
                    </Button>
                  {:else}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={update?.status === 'checking' || update?.status === 'downloading'}
                      onclick={checkForUpdates}
                    >
                      <RefreshCw
                        class={cn(
                          'size-3.5',
                          (update?.status === 'checking' || update?.status === 'downloading') &&
                            'animate-spin'
                        )}
                      />
                      {t('settings.updates.checkForUpdates')}
                    </Button>
                  {/if}
                </SettingsRow>
              </SettingsGroup>
            </Tabs.Content>
          {/if}
        </div>
      </div>
    </Tabs.Root>
  </Dialog.Content>
</Dialog.Root>

{#snippet colorActions(cancel: () => void)}
  <div class="flex items-center justify-between gap-3 border-t px-3 py-2.5">
    <p class="text-xs text-destructive">{avatarColorError ?? ''}</p>
    <div class="flex gap-2">
      <Button variant="ghost" size="sm" disabled={avatarColorLoading} onclick={cancel}
        >{t('common.cancel')}</Button
      >
      <Button size="sm" disabled={avatarColorLoading} onclick={saveAvatarColor}>
        {avatarColorLoading ? t('settings.account.saving') : t('settings.account.saveColors')}
      </Button>
    </div>
  </div>
{/snippet}

<AvatarCropDialog
  bind:open={cropOpen}
  file={cropFile}
  onCrop={(blob) => uploadMedia(blob, cropTarget)}
  title={t(`settings.crop.${cropTarget}Title`)}
  description={t(`settings.crop.${cropTarget}Description`)}
  actionLabel={t(`settings.crop.${cropTarget}Action`)}
  outputWidth={cropTarget === 'banner' ? 960 : 512}
  outputHeight={cropTarget === 'banner' ? 320 : 512}
/>
