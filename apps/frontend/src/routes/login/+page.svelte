<script lang="ts">
  import { anchor } from '#lib/anchor.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import { z } from 'zod';
  import { defaults, superForm } from 'sveltekit-superforms';
  import { zod4, zod4Client } from 'sveltekit-superforms/adapters';
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import { useSession, type MfaMethod } from '#lib/session.svelte.ts';
  import * as Card from '#lib/components/ui/card/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import * as Form from '#lib/components/ui/form/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import * as InputOTP from '#lib/components/ui/input-otp/index.js';
  import {
    Server,
    AtSign,
    Lock,
    ArrowRight,
    ArrowLeft,
    LoaderCircle,
    Mail,
    Smartphone,
  } from '@lucide/svelte';
  import { gotoRedirect, safeRedirect } from '#lib/safeRedirect.ts';
  import SsoButtons from '#lib/components/sso-buttons.svelte';
  import { serverAuth } from '#lib/sso.svelte.ts';
  import InputLoadingBar from '#lib/components/input-loading-bar.svelte';
  import AuthShell from '#lib/components/auth-shell.svelte';

  const loginSchema = z.object({
    homeServer: z
      .string()
      .trim()
      .min(1, t('auth.validation.pickServer'))
      .regex(
        /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(:\d{1,5})?$/,
        t('auth.validation.serverInvalid')
      )
      .default(anchor.homeServer),
    username: z
      .string()
      .trim()
      .min(2, t('auth.validation.usernameMin'))
      .max(32, t('auth.validation.usernameMax'))
      .regex(/^[a-zA-Z0-9._]+$/, t('auth.validation.usernameFormat'))
      .default(''),
    password: z.string().min(1, t('auth.validation.passwordRequired')).default(''),
  });

  let loading = $state(false);
  let submitError = $state('');
  let mfaChallenge = $state('');
  let mfaMethods = $state<MfaMethod[]>([]);
  let mfaMethod = $state<MfaMethod>('EMAIL');
  let mfaCode = $state('');
  let emailSent = $state(false);
  let sendingEmail = $state(false);
  let showLoginOptions = $state(false);
  const session = useSession();
  const redirectParam = page.url.searchParams.get('redirect');

  onMount(() => {
    if (page.url.searchParams.has('add')) return;

    void session.refresh().then(async (user) => {
      if (user) {
        await gotoRedirect(redirectParam);
      }
    });
  });

  const form = superForm(defaults(zod4(loginSchema)), {
    SPA: true,
    validators: zod4Client(loginSchema),
    validationMethod: 'onsubmit',
    multipleSubmits: 'prevent',
    clearOnSubmit: 'none',
    resetForm: false,
    onSubmit() {
      loading = true;
      submitError = '';
    },
    async onUpdate({ form: updatedForm }) {
      if (!updatedForm.valid) {
        loading = false;
        return;
      }

      const result = await session.login({
        homeServer: updatedForm.data.homeServer,
        username: updatedForm.data.username,
        password: updatedForm.data.password,
      });

      if (!result.ok) {
        submitError = result.error;
        loading = false;
        return;
      }

      if ('mfa' in result) {
        mfaChallenge = result.mfa.challenge;
        mfaMethods = result.mfa.methods;
        mfaMethod = result.mfa.methods.includes('TOTP') ? 'TOTP' : 'EMAIL';
        loading = false;
        return;
      }

      await gotoRedirect(redirectParam);
    },
  });

  const { form: formData, enhance } = form;
  const server = serverAuth(() => $formData.homeServer);

  async function verifyMfa(event: SubmitEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(mfaCode)) {
      submitError = t('auth.login.codeInvalid');
      return;
    }

    loading = true;
    submitError = '';
    const result = await session.completeMfa(mfaChallenge, mfaMethod, mfaCode);
    if (!result.ok) {
      submitError = result.error;
      loading = false;
      return;
    }

    await gotoRedirect(redirectParam);
  }

  async function sendEmailCode() {
    sendingEmail = true;
    submitError = '';
    const result = await session.sendMfaEmail(mfaChallenge);
    sendingEmail = false;

    if (!result.ok) {
      submitError = result.error;
      return;
    }

    emailSent = true;
    mfaCode = '';
  }

  function selectMfaMethod(method: MfaMethod) {
    mfaMethod = method;
    mfaCode = '';
    submitError = '';
    showLoginOptions = false;
  }

  function restartLogin() {
    mfaChallenge = '';
    mfaMethods = [];
    mfaCode = '';
    emailSent = false;
    showLoginOptions = false;
    submitError = '';
  }
</script>

<svelte:head>
  <title>{t('auth.login.pageTitle')}</title>
  <meta name="description" content={t('auth.login.pageDescription')} />
</svelte:head>

<AuthShell>
  <Card.Root class="w-full max-w-[400px] rounded-xl! py-5 shadow-none">
    <Card.Header class="gap-1.5 px-5 text-center">
      <Card.Title class="text-xl">
        {mfaChallenge ? t('auth.login.mfaTitle') : t('auth.login.title')}
      </Card.Title>
      <Card.Description class="text-sm">
        {mfaChallenge
          ? mfaMethod === 'EMAIL'
            ? emailSent
              ? t('auth.login.emailCodeSent')
              : t('auth.login.emailCodePrompt')
            : t('auth.login.totpPrompt')
          : t('auth.login.subtitle')}
      </Card.Description>
    </Card.Header>

    {#if mfaChallenge}
      <form onsubmit={verifyMfa}>
        <Card.Content class="space-y-2 px-5">
          {#if showLoginOptions}
            <div class="space-y-2 rounded-lg border bg-muted/50 p-2">
              <p class="px-2 pt-1 text-xs font-medium text-muted-foreground">
                {t('auth.login.chooseMethod')}
              </p>
              {#if mfaMethods.includes('TOTP')}
                <Button
                  type="button"
                  variant="ghost"
                  class="h-auto w-full justify-start gap-3 px-3 py-2.5"
                  onclick={() => selectMfaMethod('TOTP')}
                >
                  <Smartphone class="size-4" />
                  <span class="text-left">
                    <span class="block text-sm">{t('auth.login.authenticatorApp')}</span>
                    <span class="block text-xs font-normal text-muted-foreground"
                      >{t('auth.login.authenticatorAppHint')}</span
                    >
                  </span>
                </Button>
              {/if}
              {#if mfaMethods.includes('EMAIL')}
                <Button
                  type="button"
                  variant="ghost"
                  class="h-auto w-full justify-start gap-3 px-3 py-2.5"
                  onclick={() => selectMfaMethod('EMAIL')}
                >
                  <Mail class="size-4" />
                  <span class="text-left">
                    <span class="block text-sm">{t('auth.login.emailCode')}</span>
                    <span class="block text-xs font-normal text-muted-foreground"
                      >{t('auth.login.emailCodeHint')}</span
                    >
                  </span>
                </Button>
              {/if}
            </div>
          {:else if mfaMethod === 'EMAIL' && !emailSent}
            <div class="space-y-3 rounded-lg border bg-muted/50 p-4 text-center">
              <Mail class="mx-auto size-6 text-link" />
              <p class="text-sm text-muted-foreground">
                {t('auth.login.emailReady')}
              </p>
              <Button
                type="button"
                class="h-8 w-full"
                disabled={sendingEmail}
                onclick={sendEmailCode}
              >
                {#if sendingEmail}
                  <LoaderCircle class="size-4 animate-spin" />
                  {t('auth.login.sending')}
                {:else}
                  <Mail class="size-4" />
                  {t('auth.login.sendEmailCode')}
                {/if}
              </Button>
            </div>
          {:else}
            <div class="space-y-3">
              <span class="block text-center text-sm font-medium"
                >{t('auth.login.verificationCode')}</span
              >
              <InputOTP.Root
                maxlength={6}
                onComplete={() => {
                  if (mfaCode.length === 6) {
                    verifyMfa(new SubmitEvent('submit'));
                  }
                }}
                bind:value={mfaCode}
                disabled={loading}
                class="justify-center"
                aria-label={t('auth.login.codeAriaLabel')}
              >
                {#snippet children({ cells })}
                  <InputOTP.Group class="gap-2">
                    {#each cells as cell (cell)}
                      <InputOTP.Slot
                        {cell}
                        class="size-11 rounded-md border bg-background/60 font-mono text-base first:rounded-md last:rounded-md"
                      />
                    {/each}
                  </InputOTP.Group>
                {/snippet}
              </InputOTP.Root>
            </div>

            <Button type="submit" class="h-8 w-full" disabled={loading || mfaCode.length !== 6}>
              {#if loading}
                <LoaderCircle class="size-4 animate-spin" />
                <span>{t('auth.login.verifying')}</span>
              {:else}
                <span>{t('auth.login.verifyAndSignIn')}</span>
              {/if}
            </Button>

            {#if mfaMethod === 'EMAIL'}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="w-full text-muted-foreground"
                disabled={sendingEmail}
                onclick={sendEmailCode}
              >
                {sendingEmail ? t('auth.login.sending') : t('auth.login.sendNewCode')}
              </Button>
            {/if}
          {/if}

          {#if mfaMethods.length > 1 && !showLoginOptions}
            <Button
              type="button"
              variant="outline"
              class="h-8 w-full"
              onclick={() => (showLoginOptions = true)}>{t('auth.login.tryAnotherWay')}</Button
            >
          {/if}

          {#if submitError}
            <p class="text-center text-sm text-destructive" aria-live="polite">{submitError}</p>
          {/if}

          <p class="mt-2.5 text-center text-xs text-muted-foreground">
            <button
              type="button"
              class="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground"
              onclick={restartLogin}
            >
              <ArrowLeft class="size-3.5" />
              {t('auth.login.backToSignIn')}
            </button>
          </p>
        </Card.Content>
      </form>
    {:else}
      <form method="POST" use:enhance>
        <Card.Content class="space-y-2 px-5">
          <Form.Field {form} name="homeServer" class="space-y-1.5">
            <Form.Control>
              {#snippet children({ props })}
                <Form.Label class="text-muted-foreground text-xs"
                  >{t('auth.fields.homeServer')}</Form.Label
                >
                <div class="relative">
                  <Server
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />

                  <Input
                    {...props}
                    bind:value={$formData.homeServer}
                    name="homeServer"
                    placeholder="novarum.me"
                    class="h-8 pl-8"
                    autocomplete="url"
                    spellcheck="false"
                    aria-busy={server.loading}
                  />
                  <InputLoadingBar loading={server.loading} />
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          <Form.Field {form} name="username" class="space-y-1.5">
            <Form.Control>
              {#snippet children({ props })}
                <Form.Label class="text-muted-foreground text-xs"
                  >{t('auth.fields.username')}</Form.Label
                >
                <div class="relative">
                  <AtSign
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    bind:value={$formData.username}
                    name="username"
                    placeholder={t('auth.register.usernamePlaceholder')}
                    class="h-8 pl-8"
                    autocomplete="username"
                    spellcheck="false"
                    autocapitalize="none"
                  />
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          <Form.Field {form} name="password" class="space-y-1.5">
            <Form.Control>
              {#snippet children({ props })}
                <div class="flex items-center justify-between">
                  <Form.Label class="text-muted-foreground text-xs"
                    >{t('auth.fields.password')}</Form.Label
                  >
                  <a
                    href={redirectParam
                      ? `/reset-password?redirect=${encodeURIComponent(safeRedirect(redirectParam))}`
                      : '/reset-password'}
                    class="text-muted-foreground text-xs transition-colors hover:text-foreground"
                    tabindex="-1">{t('auth.login.forgotPassword')}</a
                  >
                </div>
                <div class="relative">
                  <Lock
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    type="password"
                    bind:value={$formData.password}
                    placeholder="••••••"
                    class="h-8 pl-8"
                    autocomplete="current-password"
                    name="password"
                  />
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          <Form.Button class="h-8 w-full my-1" disabled={loading}>
            {#if loading}
              <LoaderCircle class="size-4 animate-spin" />
              <span>{t('auth.login.signingIn')}</span>
            {:else}
              <span>{t('auth.login.submit')}</span>
            {/if}
          </Form.Button>

          {#if submitError}
            <p class="text-sm text-destructive">{submitError}</p>
          {/if}

          <SsoButtons
            homeServer={$formData.homeServer}
            providers={server.info?.providers ?? []}
            redirect={safeRedirect(redirectParam)}
          />

          <p class="text-muted-foreground mt-2 text-center text-xs">
            {t('auth.login.noAccount')}
            <a
              href={`/register?redirect=${safeRedirect(redirectParam)}`}
              class="cursor-pointer text-primary hover:underline">{t('auth.login.signUp')}</a
            >
          </p>
        </Card.Content>
      </form>
    {/if}
  </Card.Root>
</AuthShell>
