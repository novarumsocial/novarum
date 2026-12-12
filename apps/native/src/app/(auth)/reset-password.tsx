// Port of apps/frontend/src/routes/reset-password/+page.svelte
import { zodResolver } from '@hookform/resolvers/zod';
import { router, type Href } from 'expo-router';
import {
  ArrowLeft,
  ArrowRight,
  CircleCheck,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Server,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Pressable, View } from 'react-native';
import { z } from 'zod';
import { AuthCard, AuthField, ButtonLabel, TextLink } from '@/components/auth-card';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { anchor } from '@/lib/anchor';
import { useAuthParams } from '@/lib/safe-redirect';
import { getErrorMessage } from '@/lib/session';
import { useT } from '@/lib/i18n';

const homeServerSchema = (t: ReturnType<typeof useT>) =>
  z
    .string()
    .trim()
    .min(1, t('auth.validation.pickServer'))
    .regex(
      /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(:\d{1,5})?$/,
      t('auth.validation.serverInvalid')
    );

const requestSchema = (t: ReturnType<typeof useT>) =>
  z.object({
    homeServer: homeServerSchema(t),
    email: z.email(t('auth.validation.emailInvalid')),
  });

const resetSchema = (t: ReturnType<typeof useT>) =>
  z
    .object({
      verificationCode: z.string().regex(/^\d{6}$/, t('auth.resetPassword.codeInvalid')),
      password: z.string().min(8, t('auth.validation.passwordMin')),
      confirmPassword: z.string().min(1, t('auth.validation.confirmRequired')),
    })
    .refine((data) => data.password === data.confirmPassword, {
      path: ['confirmPassword'],
      message: t('auth.validation.passwordMismatch'),
    });

type RequestForm = z.infer<ReturnType<typeof requestSchema>>;
type ResetForm = z.infer<ReturnType<typeof resetSchema>>;

export default function ResetPassword() {
  const t = useT();
  const requestFormSchema = useMemo(() => requestSchema(t), [t]);
  const resetFormSchema = useMemo(() => resetSchema(t), [t]);
  const { query } = useAuthParams();
  const loginHref = `/login${query}` as Href;

  const [step, setStep] = useState<'request' | 'reset' | 'complete'>('request');
  const [email, setEmail] = useState('');
  const [requestLoading, setRequestLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [resetError, setResetError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const requestForm = useForm<RequestForm>({
    resolver: zodResolver(requestFormSchema),
    defaultValues: { homeServer: anchor().homeServer, email: '' },
  });

  const resetForm = useForm<ResetForm>({
    resolver: zodResolver(resetFormSchema),
    mode: 'onChange',
    defaultValues: { verificationCode: '', password: '', confirmPassword: '' },
  });

  const submitRequest = requestForm.handleSubmit(async (data) => {
    setRequestLoading(true);
    setRequestError('');

    try {
      await anchor().setHomeServer(data.homeServer);
      const address = data.email.trim().toLowerCase();
      setEmail(address);
      const { error } = await anchor().client.auth['password-reset'].request.post({
        email: address,
      });

      if (error) {
        setRequestError(getErrorMessage(error.value, t('auth.resetPassword.sendFailed')));
        return;
      }

      setStep('reset');
    } catch (error) {
      setRequestError(getErrorMessage(error, t('auth.resetPassword.sendFailedRetry')));
    } finally {
      setRequestLoading(false);
    }
  });

  const submitReset = resetForm.handleSubmit(async (data) => {
    setResetLoading(true);
    setResetError('');

    try {
      const { error } = await anchor().client.auth['reset-password'].post({
        email,
        newPassword: data.password,
        verificationCode: Number(data.verificationCode),
      });

      if (error) {
        setResetError(getErrorMessage(error.value, t('auth.resetPassword.resetFailed')));
        return;
      }

      setStep('complete');
    } catch (error) {
      setResetError(getErrorMessage(error, t('auth.resetPassword.resetFailedRetry')));
    } finally {
      setResetLoading(false);
    }
  });

  const toggle = (
    <Pressable
      onPress={() => setShowPassword(!showPassword)}
      className="h-11 justify-center px-3"
      accessibilityLabel={
        showPassword ? t('auth.register.hidePassword') : t('auth.register.showPassword')
      }
    >
      <Icon as={showPassword ? EyeOff : Eye} size={16} className="text-muted-foreground" />
    </Pressable>
  );

  const title = {
    request: t('auth.resetPassword.title'),
    reset: t('auth.resetPassword.checkInbox'),
    complete: t('auth.resetPassword.updated'),
  }[step];
  const description =
    step === 'request' ? (
      t('auth.resetPassword.subtitle')
    ) : step === 'reset' ? (
      <>
        {t('auth.resetPassword.codeSentBefore')} <Text className="text-sm">{email}</Text>
        {t('auth.resetPassword.codeSentAfter')}
      </>
    ) : undefined;

  return (
    <AuthCard
      title={title}
      description={description}
      centered={step === 'request'}
      footer={
        step !== 'complete' && (
          <>
            <Text className="text-xs text-muted-foreground">
              {t('auth.resetPassword.remember')}
            </Text>
            <TextLink onPress={() => router.replace(loginHref)}>
              {t('auth.register.signIn')}
            </TextLink>
          </>
        )
      }
    >
      {step === 'request' ? (
        <View className="gap-4">
          <AuthField
            control={requestForm.control}
            name="homeServer"
            label={t('auth.fields.homeServer')}
            icon={Server}
            placeholder="novarum.me"
            autoComplete="url"
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="next"
            onSubmitEditing={() => requestForm.setFocus('email')}
          />
          <AuthField
            control={requestForm.control}
            name="email"
            label={t('auth.fields.email')}
            icon={Mail}
            placeholder="you@example.com"
            keyboardType="email-address"
            autoComplete="email"
            textContentType="emailAddress"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            onSubmitEditing={submitRequest}
          />

          <Button size="lg" className="w-full" disabled={requestLoading} onPress={submitRequest}>
            <ButtonLabel
              loading={requestLoading}
              loadingText={t('auth.resetPassword.sendingCode')}
              text={t('auth.resetPassword.sendCode')}
            />
          </Button>

          {requestError ? (
            <Text className="text-sm text-destructive" accessibilityRole="alert">
              {requestError}
            </Text>
          ) : null}
        </View>
      ) : step === 'reset' ? (
        <View className="gap-4">
          <AuthField
            control={resetForm.control}
            name="verificationCode"
            label={t('auth.login.verificationCode')}
            icon={KeyRound}
            className="font-mono tracking-widest"
            placeholder="000000"
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            returnKeyType="next"
            onSubmitEditing={() => resetForm.setFocus('password')}
          />
          <AuthField
            control={resetForm.control}
            name="password"
            label={t('auth.resetPassword.newPassword')}
            icon={Lock}
            right={toggle}
            secureTextEntry={!showPassword}
            placeholder={t('auth.register.passwordPlaceholder')}
            autoComplete="new-password"
            textContentType="newPassword"
            autoCapitalize="none"
            returnKeyType="next"
            onSubmitEditing={() => resetForm.setFocus('confirmPassword')}
          />
          <AuthField
            control={resetForm.control}
            name="confirmPassword"
            label={t('auth.resetPassword.confirmNewPassword')}
            icon={Lock}
            secureTextEntry={!showPassword}
            placeholder={t('auth.register.confirmPasswordPlaceholder')}
            autoComplete="new-password"
            textContentType="newPassword"
            autoCapitalize="none"
            returnKeyType="go"
            onSubmitEditing={submitReset}
          />

          <View className="flex-row gap-2">
            <Button
              variant="ghost"
              size="lg"
              className="w-12 px-0"
              accessibilityLabel={t('common.back')}
              onPress={() => {
                setStep('request');
                setResetError('');
              }}
            >
              <Icon as={ArrowLeft} size={16} />
            </Button>
            <Button
              size="lg"
              className="min-w-0 flex-1"
              disabled={resetLoading}
              onPress={submitReset}
            >
              <ButtonLabel
                loading={resetLoading}
                loadingText={t('auth.resetPassword.updating')}
                text={t('auth.resetPassword.update')}
              />
            </Button>
          </View>

          {resetError ? (
            <Text className="text-sm text-destructive" accessibilityRole="alert">
              {resetError}
            </Text>
          ) : null}
        </View>
      ) : (
        <View className="gap-5">
          <View
            className="flex-row items-start gap-3 border border-emerald-400/20 bg-emerald-400/5 p-3"
            accessibilityRole="alert"
          >
            <Icon as={CircleCheck} size={16} className="mt-0.5 text-emerald-300" />
            <Text className="flex-1 text-sm text-emerald-300">
              {t('auth.resetPassword.canSignIn')}
            </Text>
          </View>
          <Button size="lg" className="w-full" onPress={() => router.replace(loginHref)}>
            <Text>{t('auth.resetPassword.returnToSignIn')}</Text>
            <Icon as={ArrowRight} size={16} className="text-primary-foreground" />
          </Button>
        </View>
      )}
    </AuthCard>
  );
}
