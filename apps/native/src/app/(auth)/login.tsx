// Port of apps/frontend/src/routes/login/+page.svelte
// Native differences: the home server field is folded behind "Sign in to a different server" (the default is
// filled in), the password has a show/hide toggle, and errors show above the button instead of under it.
import { anchor } from '@/lib/anchor';
import { zodResolver } from '@hookform/resolvers/zod';
import { router, type Href } from 'expo-router';
import {
  ArrowLeft,
  AtSign,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Server,
  Smartphone,
} from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Pressable, TextInput, View } from 'react-native';
import { z } from 'zod';
import { AuthCard, AuthField, ButtonLabel, TextLink } from '@/components/auth-card';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { useAuthParams } from '@/lib/safe-redirect';
import { SsoButtons } from '@/components/sso-buttons';
import { useServerAuth } from '@/lib/sso';
import { useSession, type MfaMethod } from '@/lib/session';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';

const loginSchema = (t: ReturnType<typeof useT>) =>
  z.object({
    homeServer: z
      .string()
      .trim()
      .min(1, t('auth.validation.pickServer'))
      .regex(
        /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(:\d{1,5})?$/,
        t('auth.validation.serverInvalid')
      ),
    username: z
      .string()
      .trim()
      .min(2, t('auth.validation.usernameMin'))
      .max(32, t('auth.validation.usernameMax'))
      .regex(/^[a-zA-Z0-9._]+$/, t('auth.validation.usernameFormat')),
    password: z.string().min(1, t('auth.validation.passwordRequired')),
  });

const mfaCodeSchema = (t: ReturnType<typeof useT>) =>
  z.string().regex(/^\d{6}$/, t('auth.login.codeInvalid'));

type LoginForm = z.infer<ReturnType<typeof loginSchema>>;

// six boxes drawn over one invisible input, so the OS one-time-code autofill and paste just work
function OtpInput({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const ref = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);
  return (
    <Pressable onPress={() => ref.current?.focus()} className="flex-row justify-center gap-2">
      {Array.from({ length: 6 }, (_, i) => (
        <View
          key={i}
          className={cn(
            'size-11 items-center justify-center rounded-md border border-input bg-background/60',
            focused && i === Math.min(value.length, 5) && 'border-ring'
          )}
        >
          <Text className="font-mono">{value[i] ?? ''}</Text>
        </View>
      ))}
      <TextInput
        ref={ref}
        autoFocus
        value={value}
        editable={!disabled}
        onChangeText={(text) => onChange(text.replace(/\D/g, '').slice(0, 6))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        maxLength={6}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        accessibilityLabel={t('auth.login.codeAriaLabel')}
        caretHidden
        style={{ position: 'absolute', inset: 0, opacity: 0 }}
      />
    </Pressable>
  );
}

export default function Login() {
  const t = useT();
  const schema = useMemo(() => loginSchema(t), [t]);
  const [loading, setLoading] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [mfaChallenge, setMfaChallenge] = useState('');
  const [mfaMethods, setMfaMethods] = useState<MfaMethod[]>([]);
  const [mfaMethod, setMfaMethod] = useState<MfaMethod>('EMAIL');
  const [mfaCode, setMfaCode] = useState('');
  const [emailSent, setEmailSent] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [showLoginOptions, setShowLoginOptions] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [pickServer, setPickServer] = useState(false);
  const session = useSession();
  const { add, query, done, redirect } = useAuthParams();

  useEffect(() => {
    if (add) return;

    void session.refresh().then((user) => {
      if (user) done();
    });
    // only once, when the screen opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { control, handleSubmit, setFocus, watch, formState } = useForm<LoginForm>({
    resolver: zodResolver(schema),
    defaultValues: { homeServer: anchor().homeServer, username: '', password: '' },
  });

  const homeServer = watch('homeServer');
  const serverAuth = useServerAuth(homeServer);

  const submit = handleSubmit(async (data) => {
    setLoading(true);
    setSubmitError('');

    const result = await session.login(data);

    if (!result.ok) {
      setSubmitError(result.error);
      setLoading(false);
      return;
    }

    if ('mfa' in result) {
      setMfaChallenge(result.mfa.challenge);
      setMfaMethods(result.mfa.methods);
      setMfaMethod(result.mfa.methods.includes('TOTP') ? 'TOTP' : 'EMAIL');
      setLoading(false);
      return;
    }

    done();
  });

  async function verifyMfa(code: string) {
    const parsed = mfaCodeSchema(t).safeParse(code);
    if (!parsed.success) {
      setSubmitError(parsed.error.issues[0]?.message ?? '');
      return;
    }

    setLoading(true);
    setSubmitError('');
    const result = await session.completeMfa(mfaChallenge, mfaMethod, parsed.data);
    if (!result.ok) {
      setSubmitError(result.error);
      setLoading(false);
      return;
    }

    done();
  }

  async function sendEmailCode() {
    setSendingEmail(true);
    setSubmitError('');
    const result = await session.sendMfaEmail(mfaChallenge);
    setSendingEmail(false);

    if (!result.ok) {
      setSubmitError(result.error);
      return;
    }

    setEmailSent(true);
    setMfaCode('');
  }

  function selectMfaMethod(method: MfaMethod) {
    setMfaMethod(method);
    setMfaCode('');
    setSubmitError('');
    setShowLoginOptions(false);
  }

  function restartLogin() {
    setMfaChallenge('');
    setMfaMethods([]);
    setMfaCode('');
    setEmailSent(false);
    setShowLoginOptions(false);
    setSubmitError('');
  }

  const changeCode = (code: string) => {
    setMfaCode(code);
    if (code.length === 6) void verifyMfa(code);
  };

  const description = mfaChallenge
    ? mfaMethod === 'EMAIL'
      ? emailSent
        ? t('auth.login.emailCodeSent')
        : t('auth.login.emailCodePrompt')
      : t('auth.login.totpPrompt')
    : t('auth.login.subtitle');

  const error = submitError ? (
    <Text className="text-center text-sm text-destructive" accessibilityLiveRegion="polite">
      {submitError}
    </Text>
  ) : null;

  return (
    <AuthCard
      title={mfaChallenge ? t('auth.login.mfaTitle') : t('auth.login.title')}
      description={description}
      footer={
        mfaChallenge ? (
          <Pressable onPress={restartLogin} hitSlop={14} className="flex-row items-center gap-1.5">
            <Icon as={ArrowLeft} size={14} className="text-muted-foreground" />
            <Text className="text-sm text-muted-foreground">{t('auth.login.backToSignIn')}</Text>
          </Pressable>
        ) : (
          <>
            <Text className="text-sm text-muted-foreground">{t('auth.login.noAccount')}</Text>
            <TextLink onPress={() => router.push(`/register${query}` as Href)}>
              {t('auth.login.signUp')}
            </TextLink>
          </>
        )
      }
    >
      {mfaChallenge ? (
        <View className="gap-5">
          {showLoginOptions ? (
            <View className="gap-1 rounded-lg border border-border bg-muted/50 p-2">
              <Text className="px-2 pt-1 text-xs font-medium text-muted-foreground">
                {t('auth.login.chooseMethod')}
              </Text>
              {mfaMethods.includes('TOTP') && (
                <Pressable
                  onPress={() => selectMfaMethod('TOTP')}
                  className="min-h-12 flex-row items-center gap-3 rounded-lg px-3 py-2.5 active:bg-accent"
                >
                  <Icon as={Smartphone} size={16} />
                  <View>
                    <Text className="text-sm">{t('auth.login.authenticatorApp')}</Text>
                    <Text className="text-xs text-muted-foreground">
                      {t('auth.login.authenticatorAppHint')}
                    </Text>
                  </View>
                </Pressable>
              )}
              {mfaMethods.includes('EMAIL') && (
                <Pressable
                  onPress={() => selectMfaMethod('EMAIL')}
                  className="min-h-12 flex-row items-center gap-3 rounded-lg px-3 py-2.5 active:bg-accent"
                >
                  <Icon as={Mail} size={16} />
                  <View>
                    <Text className="text-sm">{t('auth.login.emailCode')}</Text>
                    <Text className="text-xs text-muted-foreground">
                      {t('auth.login.emailCodeHint')}
                    </Text>
                  </View>
                </Pressable>
              )}
            </View>
          ) : mfaMethod === 'EMAIL' && !emailSent ? (
            <View className="items-center gap-3 rounded-lg border border-border bg-muted/50 p-4">
              <Icon as={Mail} size={24} className="text-link" />
              <Text className="text-center text-sm text-muted-foreground">
                {t('auth.login.emailReadyShort')}
              </Text>
              <Button className="w-full" disabled={sendingEmail} onPress={sendEmailCode}>
                {sendingEmail ? (
                  <>
                    <Spinner />
                    <Text>{t('auth.login.sending')}</Text>
                  </>
                ) : (
                  <>
                    <Icon as={Mail} size={16} className="text-primary-foreground" />
                    <Text>{t('auth.login.sendEmailCode')}</Text>
                  </>
                )}
              </Button>
            </View>
          ) : (
            <>
              <View className="gap-3">
                <Text className="text-center text-sm font-medium">
                  {t('auth.login.verificationCode')}
                </Text>
                <OtpInput value={mfaCode} onChange={changeCode} disabled={loading} />
              </View>

              {error}

              <Button
                size="lg"
                className="w-full"
                disabled={loading || mfaCode.length !== 6}
                onPress={() => verifyMfa(mfaCode)}
              >
                <ButtonLabel
                  loading={loading}
                  loadingText={t('auth.login.verifying')}
                  text={t('auth.login.verifyAndSignIn')}
                />
              </Button>

              {mfaMethod === 'EMAIL' && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  disabled={sendingEmail}
                  onPress={sendEmailCode}
                >
                  <Text className="text-muted-foreground">
                    {sendingEmail ? t('auth.login.sending') : t('auth.login.sendNewCode')}
                  </Text>
                </Button>
              )}
            </>
          )}

          {mfaMethods.length > 1 && !showLoginOptions && (
            <Button variant="outline" className="w-full" onPress={() => setShowLoginOptions(true)}>
              <Text>{t('auth.login.tryAnotherWay')}</Text>
            </Button>
          )}
        </View>
      ) : (
        <View className="gap-4">
          {pickServer || formState.errors.homeServer ? (
            <AuthField
              control={control}
              name="homeServer"
              label={t('auth.fields.homeServer')}
              icon={Server}
              right={
                serverAuth.loading ? (
                  <View className="pr-3">
                    <Spinner />
                  </View>
                ) : null
              }
              placeholder="novarum.me"
              autoComplete="url"
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
              onSubmitEditing={() => setFocus('username')}
            />
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('auth.login.serverA11y', { server: watch('homeServer') })}
              onPress={() => setPickServer(true)}
              className="min-h-11 flex-row items-center gap-2 active:opacity-70"
            >
              <Icon as={Server} size={16} className="text-muted-foreground" />
              <Text className="flex-1 text-sm text-muted-foreground" numberOfLines={1}>
                {t('auth.login.signingInTo')}{' '}
                <Text className="text-sm font-medium">{watch('homeServer')}</Text>
              </Text>
              <Text className="text-sm text-link">{t('auth.login.change')}</Text>
            </Pressable>
          )}
          <AuthField
            control={control}
            name="username"
            label={t('auth.fields.username')}
            icon={AtSign}
            placeholder={t('auth.register.usernamePlaceholder')}
            autoComplete="username"
            textContentType="username"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="next"
            onSubmitEditing={() => setFocus('password')}
          />
          <AuthField
            control={control}
            name="password"
            label={t('auth.fields.password')}
            icon={Lock}
            labelRight={
              <Pressable
                accessibilityRole="link"
                hitSlop={14}
                onPress={() => router.push(`/reset-password${query}` as Href)}
              >
                <Text className="text-xs text-muted-foreground">
                  {t('auth.login.forgotPassword')}
                </Text>
              </Pressable>
            }
            right={
              <Pressable
                onPress={() => setShowPassword(!showPassword)}
                className="h-11 justify-center px-3"
                accessibilityRole="button"
                accessibilityLabel={
                  showPassword ? t('auth.register.hidePassword') : t('auth.register.showPassword')
                }
              >
                <Icon
                  as={showPassword ? EyeOff : Eye}
                  size={16}
                  className="text-muted-foreground"
                />
              </Pressable>
            }
            secureTextEntry={!showPassword}
            placeholder="••••••••"
            autoComplete="current-password"
            textContentType="password"
            returnKeyType="go"
            onSubmitEditing={submit}
          />

          {submitError ? (
            <Text className="text-sm text-destructive" accessibilityLiveRegion="polite">
              {submitError}
            </Text>
          ) : null}

          <Button size="lg" className="w-full" disabled={loading} onPress={submit}>
            <ButtonLabel
              loading={loading}
              loadingText={t('auth.login.signingIn')}
              text={t('auth.login.submit')}
            />
          </Button>

          <SsoButtons
            homeServer={homeServer}
            providers={serverAuth.info?.providers ?? []}
            redirect={redirect}
          />
        </View>
      )}
    </AuthCard>
  );
}
