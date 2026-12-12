// Port of the "voice" tab of apps/frontend/src/lib/components/settings-dialog.svelte
// Native differences: device pickers become the phone's audio output (speaker / earpiece / Bluetooth) and front/back camera,
// and there is no screen sharing section yet.
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { MicLevelMeter } from '@/components/mic-level-meter';
import { SettingsGroup, SettingsPage } from '@/components/settings-group';
import { SettingsRow, SettingsSwitchRow } from '@/components/settings-row';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useT } from '@/lib/i18n';
import { useSettings } from '@/lib/settings';
import { MicModes } from '../../../../modules/mic-modes';
import { useVoice, voice, type AudioOutput, type CameraFacing } from '@/lib/voice';
import { ConnectionState } from 'livekit-client';

function Choice<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View className="flex-row gap-2">
      {options.map((option) => (
        <Button
          key={option.value}
          variant={option.value === value ? 'default' : 'outline'}
          size="sm"
          className="flex-1"
          onPress={() => onChange(option.value)}
        >
          <Text>{option.label}</Text>
        </Button>
      ))}
    </View>
  );
}

export default function VoiceSettings() {
  const t = useT();
  const echo = useSettings((s) => s.voiceEchoCancellation);
  const gain = useSettings((s) => s.voiceAutoGainControl);
  const noise = useSettings((s) => s.noiseCancellation);
  const othersCallSounds = useSettings((s) => s.othersCallSounds);
  const update = useSettings((s) => s.update);
  const audioOutput = useVoice((s) => s.audioOutput);
  const audioOutputs = useVoice((s) => s.audioOutputs);
  const cameraFacing = useVoice((s) => s.cameraFacing);
  const testing = useVoice((s) => s.audioLoopbackTesting);
  const inCall = useVoice((s) => s.connectionState === ConnectionState.Connected);
  const testTrack = useVoice((s) => s.audioLoopbackTrack);
  const [deviceError, setDeviceError] = useState<string | null>(null);

  // the mic test stops when you leave the screen
  useEffect(() => () => void voice().setAudioLoopbackTesting(false), []);

  // before the first call the phone has not listed its outputs yet
  const outputs = audioOutputs.length ? audioOutputs : (['speaker', 'earpiece'] as AudioOutput[]);

  async function run(action: () => Promise<void>, error: string) {
    setDeviceError(null);
    try {
      await action();
    } catch {
      setDeviceError(error);
    }
  }

  return (
    <SettingsPage description={t('settings.voice.descriptionNative')}>
      <SettingsGroup title={t('settings.voice.devices')}>
        <SettingsRow
          title={t('settings.voice.audioOutput')}
          description={t('settings.voice.audioOutputDescription')}
          stacked
        >
          <Choice
            options={outputs.map((value) => ({
              value,
              label: t(`settings.voice.output.${value}`),
            }))}
            value={audioOutput}
            onChange={(value) =>
              run(() => voice().setAudioOutput(value), t('settings.voice.audioOutputError'))
            }
          />
        </SettingsRow>
        <SettingsRow title={t('settings.voice.camera')} stacked>
          <Choice<CameraFacing>
            options={[
              { value: 'user', label: t('settings.voice.front') },
              { value: 'environment', label: t('settings.voice.back') },
            ]}
            value={cameraFacing}
            onChange={(value) =>
              run(() => voice().setCameraFacing(value), t('settings.voice.cameraError'))
            }
          />
        </SettingsRow>
        {deviceError ? (
          <Text className="px-4 py-2 text-xs text-destructive" accessibilityLiveRegion="polite">
            {deviceError}
          </Text>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title={t('settings.voice.processing')}>
        <SettingsSwitchRow
          title={t('settings.voice.echoCancellation')}
          description={t('settings.voice.echoCancellationDescription')}
          value={echo}
          onValueChange={(value) => void voice().setEchoCancellation(value)}
        />
        <SettingsSwitchRow
          title={t('settings.voice.autoGainControl')}
          description={t('settings.voice.autoGainControlDescription')}
          value={gain}
          onValueChange={(value) => void voice().setAutoGainControl(value)}
        />
        <SettingsSwitchRow
          title={t('settings.voice.noiseSuppression')}
          description={t('settings.voice.noiseSuppressionDescription')}
          value={noise}
          onValueChange={(value) => void voice().setNoiseCancellation(value)}
        />
        {MicModes ? (
          <SettingsRow
            title={t('settings.voice.voiceIsolation')}
            description={t('settings.voice.voiceIsolationDescription')}
            stacked
          >
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              disabled={!inCall && !testing}
              onPress={() => MicModes?.showPicker()}
            >
              <Text>{t('settings.voice.chooseMicMode')}</Text>
            </Button>
          </SettingsRow>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title={t('settings.voice.soundEffects')}>
        <SettingsSwitchRow
          title={t('settings.voice.othersSounds')}
          description={t('settings.voice.othersSoundsDescription')}
          value={othersCallSounds}
          onValueChange={(value) => update({ othersCallSounds: value })}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t('settings.voice.micTestTitle')}
        description={t('settings.voice.micTestDescriptionNative')}
      >
        <View className="gap-3 px-4 py-3.5">
          <MicLevelMeter track={testTrack} />
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            onPress={() =>
              run(() => voice().setAudioLoopbackTesting(!testing), t('settings.voice.micTestError'))
            }
          >
            <Text>
              {testing ? t('settings.voice.stopTest') : t('settings.voice.testMicrophone')}
            </Text>
          </Button>
        </View>
      </SettingsGroup>
    </SettingsPage>
  );
}
