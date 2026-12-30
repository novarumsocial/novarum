// Port of the "langt" tab of apps/frontend/src/lib/components/settings-dialog.svelte
import { Pressable, View } from 'react-native';
import { SettingsGroup, SettingsPage } from '@/components/settings-group';
import { Text } from '@/components/ui/text';
import { languageOptions, useT } from '@/lib/i18n';
import { openLink } from '@/lib/navigation';
import { useSettings, type TimeFormat } from '@/lib/settings';
import { cn } from '@/lib/utils';

const timeFormats: TimeFormat[] = ['auto', '12hr', '24hr'];

function RadioRow({
  label,
  description,
  selected,
  onPress,
}: {
  label: string;
  description?: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      className="flex-row items-center justify-between gap-4 px-4 py-3 active:bg-accent"
    >
      <View className="min-w-0 flex-1">
        <Text className="text-sm font-medium">{label}</Text>
        {description ? (
          <Text className="mt-0.5 text-xs text-muted-foreground">{description}</Text>
        ) : null}
      </View>
      <View
        className={cn(
          'size-5 items-center justify-center rounded-full border',
          selected ? 'border-primary' : 'border-input'
        )}
      >
        {selected && <View className="size-2.5 rounded-full bg-primary" />}
      </View>
    </Pressable>
  );
}

export default function Language() {
  const language = useSettings((s) => s.language);
  const timeFormat = useSettings((s) => s.timeFormat);
  const update = useSettings((s) => s.update);
  const t = useT();

  return (
    <SettingsPage description={t('settings.languageTime.description')}>
      <SettingsGroup title={t('settings.languageTime.language')}>
        {languageOptions.map((option) => (
          <RadioRow
            key={option.value}
            label={option.label}
            selected={language === option.value}
            onPress={() => update({ language: option.value })}
          />
        ))}
        <Text
          accessibilityRole="link"
          className="self-start px-4 py-3 text-xs text-primary"
          onPress={() => openLink('https://hosted.weblate.org/engage/novarum/')}
        >
          {t('settings.languageTime.helpTranslate')}
        </Text>
      </SettingsGroup>

      <SettingsGroup title={t('settings.languageTime.timeFormat')}>
        {timeFormats.map((format) => (
          <RadioRow
            key={format}
            label={t(`settings.languageTime.${format}`)}
            description={t(`settings.languageTime.${format}Example`)}
            selected={timeFormat === format}
            onPress={() => update({ timeFormat: format })}
          />
        ))}
      </SettingsGroup>
    </SettingsPage>
  );
}
