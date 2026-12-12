// Port of the "account" tab of apps/frontend/src/lib/components/settings-dialog.svelte
import { BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { Camera, ChevronRight } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { z } from 'zod';
import { AvatarCrop } from '@/components/avatar-crop';
import { Avatar } from '@/components/avatar';
import { Markdown } from '@/components/markdown';
import { SettingsGroup, SettingsPage } from '@/components/settings-group';
import { SettingsRow } from '@/components/settings-row';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Sheet } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { Textarea } from '@/components/ui/input';
import { anchor } from '@/lib/anchor';
import { chat } from '@/lib/chat-state';
import { useT } from '@/lib/i18n';
import { session, useSession } from '@/lib/session';
import { useSettings } from '@/lib/settings';
import { useThemeColors } from '@/lib/theme';
import { cn } from '@/lib/utils';

type Target = 'avatar' | 'banner';

const imageTypeSchema = z.enum(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);
const hexSchema = z.string().regex(/^#[0-9A-F]{6}$/);

// no color picker on a phone: a few good colors, or type a hex
const presets = [
  '#E11D48',
  '#EA580C',
  '#D97706',
  '#65A30D',
  '#059669',
  '#0D9488',
  '#0891B2',
  '#2563EB',
  '#4F46E5',
  '#7C3AED',
  '#C026D3',
  '#DB2777',
];

const crops = {
  avatar: { width: 512, height: 512 },
  banner: { width: 960, height: 320 },
};

// the profile changed: reload it and tell the open chat, like the web does after each save
async function syncProfile() {
  const user = await session().refresh();
  if (!user) return;
  chat().updateUserProfile(user.id, {
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    avatarColor: user.avatarColor,
    speakingRingColor: user.speakingRingColor,
    bannerUrl: user.bannerUrl,
    about: user.about,
  });
}

export default function Account() {
  const t = useT();
  const user = useSession((s) => s.user);
  const circleIcons = useSettings((s) => s.circleIcons);
  const colors = useThemeColors();

  const savedAvatarColor = user?.avatarColor ?? '#6366F1';
  const savedSpeakingRing = user?.speakingRingColor ?? '#00d492';
  const [about, setAbout] = useState('');
  const [aboutLoading, setAboutLoading] = useState(false);
  const [aboutError, setAboutError] = useState<string | null>(null);
  const [aboutSaved, setAboutSaved] = useState(false);
  const [pending, setPending] = useState<{ avatar?: string; ring?: string }>({});
  const [editingColor, setEditingColor] = useState<'avatar' | 'ring' | null>(null);
  const [colorLoading, setColorLoading] = useState(false);
  const [colorError, setColorError] = useState<string | null>(null);
  const [crop, setCrop] = useState<{
    target: Target;
    uri: string;
    width: number;
    height: number;
  } | null>(null);
  const [mediaLoading, setMediaLoading] = useState<Target | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const avatarColor = pending.avatar ?? savedAvatarColor;
  const speakingRing = pending.ring ?? savedSpeakingRing;
  const displayName = user?.displayName || user?.username || '?';
  const handle = user?.handle || `@${user?.username ?? 'you'}`;

  useEffect(() => setAbout(user?.about ?? ''), [user?.about]);

  async function selectMedia(target: Target) {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 1,
    });
    const asset = result.assets?.[0];
    if (result.canceled || !asset) return;

    const type = imageTypeSchema.safeParse(asset.mimeType);
    if (!type.success) {
      setMediaError(t('settings.account.imageTypeError'));
      return;
    }

    setMediaError(null);
    if (type.data === 'image/gif') void uploadMedia(asset.uri, target, 'image/gif');
    else setCrop({ target, uri: asset.uri, width: asset.width, height: asset.height });
  }

  async function uploadMedia(uri: string, target: Target, type: 'image/gif' | 'image/png') {
    setMediaLoading(target);
    setMediaError(null);

    try {
      // React Native sends a file as a `{ uri, name, type }` form part. Eden only builds multipart bodies
      // from web `File`s, so this one request goes through fetch (cookies come from the phone's cookie store).
      const form = new FormData();
      form.append(target, {
        uri,
        name: `${target}.${type === 'image/gif' ? 'gif' : 'png'}`,
        type,
      } as unknown as Blob);
      const response = await fetch(`${anchor().baseUrl}/user/${target}`, {
        method: 'POST',
        body: form,
        credentials: 'include',
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      await syncProfile();
    } catch {
      setMediaError(t(`settings.account.upload${target === 'avatar' ? 'Avatar' : 'Banner'}Error`));
    } finally {
      setMediaLoading(null);
    }
  }

  async function saveAbout() {
    setAboutLoading(true);
    setAboutError(null);
    setAboutSaved(false);

    try {
      const result = await anchor().client.user.about.post({ about: about.trim() || null });
      if (result.error || !result.data || 'error' in result.data) {
        setAboutError(t('settings.account.aboutError'));
        return;
      }

      await syncProfile();
      setAboutSaved(true);
    } catch {
      setAboutError(t('settings.account.aboutError'));
    } finally {
      setAboutLoading(false);
    }
  }

  async function saveColors() {
    const avatar = hexSchema.safeParse(avatarColor.toUpperCase());
    const ring = hexSchema.safeParse(speakingRing.toUpperCase());
    if (!avatar.success || !ring.success) {
      setColorError(t('settings.account.colorFormatError'));
      return;
    }

    setColorLoading(true);
    setColorError(null);

    try {
      const result = await anchor().client.user.avatar.color.post({
        avatarColor: avatar.data,
        speakingRingColor: ring.data,
      });
      if (result.error || !result.data || 'error' in result.data) {
        setColorError(t('settings.account.avatarColorError'));
        return;
      }

      await syncProfile();
      closeColors();
    } catch {
      setColorError(t('settings.account.avatarColorError'));
    } finally {
      setColorLoading(false);
    }
  }

  function closeColors() {
    setEditingColor(null);
    setPending({});
    setColorError(null);
  }

  const setColor = (value: string) =>
    setPending({ ...pending, [editingColor === 'ring' ? 'ring' : 'avatar']: value });
  const editedColor = editingColor === 'ring' ? speakingRing : avatarColor;
  const validColor = (value: string, fallback: string) =>
    hexSchema.safeParse(value.toUpperCase()).success ? value : fallback;

  const colorButton = (label: string, color: string, which: 'avatar' | 'ring') => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => setEditingColor(which)}
      hitSlop={6}
      className="flex-row items-center gap-1 active:opacity-70"
    >
      <View
        className={cn('size-9 border border-border', circleIcons && 'rounded-full')}
        style={{ backgroundColor: validColor(color, '#000000') }}
      />
      <Icon as={ChevronRight} size={18} className="text-muted-foreground" />
    </Pressable>
  );

  const mediaDisabled = mediaLoading !== null;

  return (
    <SettingsPage description={t('settings.account.description')}>
      <View className="overflow-hidden bg-card">
        <Pressable
          accessibilityLabel={t('settings.account.changeBannerLabel')}
          disabled={mediaDisabled}
          onPress={() => selectMedia('banner')}
          className="aspect-[3/1] w-full items-center justify-center"
          style={{ backgroundColor: avatarColor }}
        >
          {user?.bannerUrl ? (
            <Image
              source={{ uri: user.bannerUrl }}
              contentFit="cover"
              autoplay={false}
              style={{ position: 'absolute', width: '100%', height: '100%' }}
            />
          ) : null}
          <View className="flex-row items-center gap-2 bg-black/45 px-3 py-1.5">
            {mediaLoading === 'banner' ? (
              <Spinner />
            ) : (
              <Icon as={Camera} size={16} className="text-white" />
            )}
            <Text className="text-xs font-medium text-white">
              {mediaLoading === 'banner'
                ? t('settings.account.uploading')
                : t('settings.account.changeBanner')}
            </Text>
          </View>
        </Pressable>

        <View className="flex-row items-end gap-4 px-4 pb-4">
          <Pressable
            accessibilityLabel={t('settings.account.changeAvatarLabel')}
            disabled={mediaDisabled}
            onPress={() => selectMedia('avatar')}
            className={cn(
              '-mt-10 size-20 shrink-0 overflow-hidden border-4 border-card',
              circleIcons && 'rounded-full'
            )}
            style={{ backgroundColor: avatarColor }}
          >
            <Avatar src={user?.avatarUrl} name={displayName} className="size-full bg-transparent" />
            <View className="absolute inset-0 items-center justify-center bg-black/30">
              {mediaLoading === 'avatar' ? (
                <Spinner />
              ) : (
                <Icon as={Camera} size={20} className="text-white" />
              )}
            </View>
          </Pressable>
          <View className="min-w-0 flex-1 pt-3">
            <Text className="text-base font-semibold" numberOfLines={1}>
              {user?.displayName || user?.username || t('settings.account.yourProfile')}
            </Text>
            <Text className="text-xs text-muted-foreground" numberOfLines={1}>
              {handle}
            </Text>
          </View>
        </View>
        {mediaError ? (
          <Text className="px-4 pb-3 text-xs text-destructive">{mediaError}</Text>
        ) : null}
      </View>

      <SettingsGroup title={t('settings.account.aboutMe')}>
        <View>
          <Textarea
            value={about}
            onChangeText={(text) => {
              setAbout(text);
              setAboutSaved(false);
            }}
            maxLength={512}
            placeholder={t('settings.account.aboutPlaceholder')}
            accessibilityLabel={t('settings.account.aboutMe')}
            className="border-0 bg-transparent px-4 py-3.5 text-base"
          />
          <View className="flex-row items-center justify-between gap-3 px-4 pb-3">
            {aboutError ? (
              <Text className="text-sm text-destructive">{aboutError}</Text>
            ) : (
              <Text className="text-sm text-muted-foreground">
                {aboutSaved ? t('settings.account.saved') : `${about.length}/512`}
              </Text>
            )}
          </View>
          {about.trim() && /[*_`~>#\[]|@\S+:\S+/.test(about) ? (
            <View className="mx-4 mb-3 border-l-2 border-border pl-3">
              <Text className="text-xs font-bold tracking-wider text-muted-foreground uppercase">
                {t('settings.account.preview')}
              </Text>
              <Markdown content={about} links className="text-sm leading-5 text-foreground/80" />
            </View>
          ) : null}
          {about !== (user?.about ?? '') && !aboutSaved ? (
            <Button className="mx-4 mb-4" disabled={aboutLoading} onPress={saveAbout}>
              <Text>{aboutLoading ? t('settings.account.saving') : t('common.save')}</Text>
            </Button>
          ) : null}
        </View>
      </SettingsGroup>

      <SettingsGroup
        title={t('settings.account.colors')}
        description={t('settings.account.colorsDescription')}
      >
        <SettingsRow
          title={t('settings.account.avatarColor')}
          description={t('settings.account.avatarColorDescription')}
        >
          {colorButton(t('settings.account.changeAvatarColor'), avatarColor, 'avatar')}
        </SettingsRow>
        <SettingsRow
          title={t('settings.account.speakingRing')}
          description={t('settings.account.speakingRingDescription')}
        >
          {colorButton(t('settings.account.changeSpeakingRingColor'), speakingRing, 'ring')}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t('settings.account.signInDetails')}>
        <SettingsRow
          title={t('settings.account.displayName')}
          description={t('settings.account.displayNameNative')}
          stacked
        >
          <Text selectable className="text-base" numberOfLines={1}>
            {user?.displayName || user?.username || ''}
          </Text>
        </SettingsRow>
        <SettingsRow
          title={t('settings.account.emailAddress')}
          description={t('settings.account.emailAddressDescriptionNative')}
          stacked
        >
          <Text selectable className="text-base" numberOfLines={1}>
            {user?.email ?? ''}
          </Text>
        </SettingsRow>
      </SettingsGroup>

      <Sheet
        open={editingColor !== null}
        onClose={closeColors}
        title={
          editingColor === 'ring'
            ? t('settings.account.speakingRing')
            : t('settings.account.avatarColor')
        }
        subtitle={t('settings.account.pickColor')}
      >
        <View className="gap-4 px-4 pt-3 pb-2">
          <View className="flex-row flex-wrap gap-2">
            {presets.map((preset) => (
              <Pressable
                key={preset}
                accessibilityLabel={preset}
                onPress={() => setColor(preset)}
                className={cn(
                  'size-10 border-2',
                  editedColor.toUpperCase() === preset ? 'border-foreground' : 'border-transparent'
                )}
                style={{ backgroundColor: preset }}
              />
            ))}
          </View>
          <BottomSheetTextInput
            value={editedColor}
            onChangeText={(text) =>
              setColor(`#${text.replace(/[^0-9a-fA-F]/g, '').slice(0, 6)}`.toUpperCase())
            }
            autoCapitalize="characters"
            autoCorrect={false}
            placeholder="#6366F1"
            placeholderTextColor={colors['muted-foreground']}
            style={{
              height: 44,
              paddingHorizontal: 12,
              borderWidth: 1,
              borderColor: colors.input,
              color: colors.foreground,
              backgroundColor: colors.background,
              fontFamily: 'IBMPlexMono_400Regular',
            }}
          />
          <View className="flex-row items-center justify-between gap-3">
            <Text className="flex-1 text-xs text-destructive">{colorError ?? ''}</Text>
            <Button variant="ghost" size="sm" disabled={colorLoading} onPress={closeColors}>
              <Text>{t('common.cancel')}</Text>
            </Button>
            <Button size="sm" disabled={colorLoading} onPress={saveColors}>
              <Text>
                {colorLoading ? t('settings.account.saving') : t('settings.account.saveColors')}
              </Text>
            </Button>
          </View>
        </View>
      </Sheet>

      <AvatarCrop
        image={crop}
        onClose={() => setCrop(null)}
        onCrop={(uri) => {
          if (crop) void uploadMedia(uri, crop.target, 'image/png');
          setCrop(null);
        }}
        title={crop ? t(`settings.crop.${crop.target}Title`) : undefined}
        description={crop ? t(`settings.crop.${crop.target}Description`) : undefined}
        actionLabel={crop ? t(`settings.crop.${crop.target}Action`) : undefined}
        outputWidth={crop ? crops[crop.target].width : undefined}
        outputHeight={crop ? crops[crop.target].height : undefined}
      />
    </SettingsPage>
  );
}
