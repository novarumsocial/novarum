// Port of apps/frontend/src/routes/register/+page.svelte
import { anchor } from '@/lib/anchor';
import { zodResolver } from '@hookform/resolvers/zod';
import { router, type Href } from 'expo-router';
import {
  AtSign,
  CircleCheck,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Server,
  Ticket,
  User,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { Pressable, View } from 'react-native';
import { Spinner } from '@/components/ui/spinner';
import { z } from 'zod';
import { AuthCard, AuthField, ButtonLabel, TextLink } from '@/components/auth-card';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useAuthParams } from '@/lib/safe-redirect';
import { useSession } from '@/lib/session';
import { SsoButtons } from '@/components/sso-buttons';
import { useServerAuth } from '@/lib/sso';
import { useT } from '@/lib/i18n';

const registerSchema = (t: ReturnType<typeof useT>) =>
  z
    .object({
      username: z
        .string()
        .trim()
        .min(2, t('auth.validation.usernameMin'))
        .max(32, t('auth.validation.usernameMax'))
        .regex(/^[a-zA-Z0-9._]+$/, t('auth.validation.usernameFormat')),
      homeserver: z
        .string()
        .trim()
        .min(1, t('auth.validation.pickServer'))
        .regex(
          /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(:\d{1,5})?$/,
          t('auth.validation.serverInvalid')
        ),
      displayName: z.string().trim().max(64, t('auth.validation.displayNameMax')),
      email: z.email(t('auth.validation.emailInvalid')),
      password: z.string().min(8, t('auth.validation.passwordMin')),
      confirmPassword: z.string().min(1, t('auth.validation.confirmRequired')),
      inviteCode: z.string().trim().max(64),
    })
    .refine((data) => data.password === data.confirmPassword, {
      path: ['confirmPassword'],
      message: t('auth.validation.passwordMismatch'),
    });

const Required = () => <Text className="text-sm font-medium text-destructive">*</Text>;

const Ok = ({ children }: { children: string }) => (
  <View className="flex-row items-center gap-1">
    <Icon as={CircleCheck} size={12} className="text-emerald-400" />
    <Text className="text-xs text-emerald-400">{children}</Text>
  </View>
);

type RegisterForm = z.infer<ReturnType<typeof registerSchema>>;

export default function Register() {
  const t = useT();
  const schema = useMemo(() => registerSchema(t), [t]);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const session = useSession();
  const { query, done, redirect } = useAuthParams();

  const { control, handleSubmit, setFocus } = useForm<RegisterForm>({
    resolver: zodResolver(schema),
    mode: 'onChange',
    defaultValues: {
      username: '',
      homeserver: anchor().homeServer,
      displayName: '',
      email: '',
      password: '',
      confirmPassword: '',
      inviteCode: '',
    },
  });
  const [username, homeserver, password, confirmPassword] = useWatch({
    control,
    name: ['username', 'homeserver', 'password', 'confirmPassword'],
  });
  const handle = `@${username || 'username'}:${homeserver || 'server'}`;
  const serverAuth = useServerAuth(homeserver);
  const passwordSignup = serverAuth.info?.passwordSignup ?? true;

  const submit = handleSubmit(async (data) => {
    setLoading(true);
    setSubmitError('');

    const result = await session.signup({
      homeServer: data.homeserver,
      username: data.username,
      displayName: data.displayName,
      email: data.email,
      password: data.password,
      inviteCode: data.inviteCode,
    });

    if (!result.ok) {
      setSubmitError(result.error);
      setLoading(false);
      return;
    }

    done();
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

  return (
    <AuthCard
      title={t('auth.register.title')}
      description={t('auth.register.subtitle')}
      footer={
        <>
          <Text className="text-xs text-muted-foreground">{t('auth.register.haveAccount')}</Text>
          <TextLink onPress={() => router.replace(`/login${query}` as Href)}>
            {t('auth.register.signIn')}
          </TextLink>
        </>
      }
    >
      <View className="gap-4">
        <View className="gap-2">
          {passwordSignup && (
            <AuthField
              control={control}
              name="username"
              label={
                <>
                  {t('auth.fields.username')} <Required />
                </>
              }
              icon={AtSign}
              placeholder={t('auth.register.usernamePlaceholder')}
              autoComplete="username-new"
              textContentType="username"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
              onSubmitEditing={() => setFocus('homeserver')}
            />
          )}
          <AuthField
            control={control}
            name="homeserver"
            label={
              <>
                {t('auth.fields.homeServer')} <Required />
              </>
            }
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
            onSubmitEditing={() => setFocus('displayName')}
          />
          {passwordSignup && (
            <Text className="text-xs text-muted-foreground">
              {t('auth.register.handlePreview')} <Text className="font-mono text-xs">{handle}</Text>
            </Text>
          )}
        </View>

        {passwordSignup ? (
          <>
            <AuthField
              control={control}
              name="displayName"
              label={
                <>
                  {t('auth.register.displayName')}{' '}
                  <Text className="text-sm text-muted-foreground">
                    {t('auth.register.optional')}
                  </Text>
                </>
              }
              icon={User}
              placeholder={t('auth.register.displayNamePlaceholder')}
              autoComplete="name"
              textContentType="nickname"
              maxLength={64}
              returnKeyType="next"
              onSubmitEditing={() => setFocus('email')}
            />

            <AuthField
              control={control}
              name="email"
              label={
                <>
                  {t('auth.fields.email')} <Required />
                </>
              }
              icon={Mail}
              placeholder="you@example.com"
              keyboardType="email-address"
              autoComplete="email"
              textContentType="emailAddress"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
              onSubmitEditing={() => setFocus('password')}
            />

            <View className="gap-1.5">
              <AuthField
                control={control}
                name="password"
                label={
                  <>
                    {t('auth.fields.password')} <Required />
                  </>
                }
                icon={Lock}
                right={toggle}
                secureTextEntry={!showPassword}
                placeholder={t('auth.register.passwordPlaceholder')}
                autoComplete="new-password"
                textContentType="newPassword"
                autoCapitalize="none"
                returnKeyType="next"
                onSubmitEditing={() => setFocus('confirmPassword')}
              />
              {password.length >= 8 && <Ok>{t('auth.register.looksGood')}</Ok>}
            </View>

            <View className="gap-1.5">
              <AuthField
                control={control}
                name="confirmPassword"
                label={
                  <>
                    {t('auth.register.confirmPassword')} <Required />
                  </>
                }
                icon={Lock}
                secureTextEntry={!showPassword}
                placeholder={t('auth.register.confirmPasswordPlaceholder')}
                autoComplete="new-password"
                textContentType="newPassword"
                autoCapitalize="none"
                returnKeyType="go"
                onSubmitEditing={submit}
              />
              {confirmPassword && confirmPassword === password && (
                <Ok>{t('auth.register.matches')}</Ok>
              )}
            </View>

            {serverAuth.info?.inviteOnly && (
              <View className="gap-1.5">
                <AuthField
                  control={control}
                  name="inviteCode"
                  label={
                    <>
                      {t('auth.register.inviteCode')} <Required />
                    </>
                  }
                  icon={Ticket}
                  placeholder={t('auth.register.inviteCodePlaceholder')}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Text className="text-xs text-muted-foreground">
                  {t('auth.register.inviteOnly', { server: homeserver })}
                </Text>
              </View>
            )}

            <Button size="lg" className="w-full" disabled={loading} onPress={submit}>
              <ButtonLabel
                loading={loading}
                loadingText={t('auth.register.creating')}
                text={t('auth.register.createAccount')}
              />
            </Button>

            {submitError ? <Text className="text-sm text-destructive">{submitError}</Text> : null}
          </>
        ) : (
          <Text className="text-sm text-muted-foreground">
            {t('auth.register.ssoOnly', { server: homeserver })}
          </Text>
        )}

        <SsoButtons
          homeServer={homeserver}
          providers={serverAuth.info?.providers ?? []}
          redirect={redirect}
        />
      </View>
    </AuthCard>
  );
}
