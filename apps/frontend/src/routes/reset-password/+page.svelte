<script lang="ts">
  import { page } from '$app/state';
  import { anchor } from '#lib/anchor.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import { Button } from '#lib/components/ui/button/index.js';
  import * as Card from '#lib/components/ui/card/index.js';
  import * as Form from '#lib/components/ui/form/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { safeRedirect } from '#lib/safeRedirect.ts';
  import { getErrorMessage } from '#lib/session.svelte.ts';
  import {
    ArrowLeft,
    CircleCheck,
    Eye,
    EyeOff,
    KeyRound,
    LoaderCircle,
    Lock,
    Mail,
    Server,
  } from '@lucide/svelte';
  import { defaults, superForm } from 'sveltekit-superforms';
  import { zod4, zod4Client } from 'sveltekit-superforms/adapters';
  import { z } from 'zod';

  const homeServerSchema = z
    .string()
    .trim()
    .min(1, t('auth.validation.pickServer'))
    .regex(
      /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(:\d{1,5})?$/,
      t('auth.validation.serverInvalid')
    );

  const requestSchema = z.object({
    homeServer: homeServerSchema.default(anchor.homeServer),
    email: z.email(t('auth.validation.emailInvalid')).default(''),
  });

  const resetSchema = z
    .object({
      verificationCode: z
        .string()
        .regex(/^\d{6}$/, t('auth.resetPassword.codeInvalid'))
        .default(''),
      password: z.string().min(8, t('auth.validation.passwordMin')).default(''),
      confirmPassword: z.string().min(1, t('auth.validation.confirmRequired')).default(''),
    })
    .refine((data) => data.password === data.confirmPassword, {
      path: ['confirmPassword'],
      message: t('auth.validation.passwordMismatch'),
    });

  const redirectParam = page.url.searchParams.get('redirect');
  const loginHref = redirectParam
    ? `/login?redirect=${encodeURIComponent(safeRedirect(redirectParam))}`
    : '/login';

  let step = $state<'request' | 'reset' | 'complete'>('request');
  let email = $state('');
  let requestLoading = $state(false);
  let resetLoading = $state(false);
  let requestError = $state('');
  let resetError = $state('');
  let showPassword = $state(false);

  const requestForm = superForm(defaults(zod4(requestSchema)), {
    SPA: true,
    validators: zod4Client(requestSchema),
    validationMethod: 'onsubmit',
    multipleSubmits: 'prevent',
    resetForm: false,
    onSubmit() {
      requestLoading = true;
      requestError = '';
    },
    async onUpdate({ form }) {
      if (!form.valid) {
        requestLoading = false;
        return;
      }

      try {
        await anchor.setHomeServer(form.data.homeServer);
        email = form.data.email.trim().toLowerCase();
        const { error } = await anchor.client.auth['password-reset'].request.post({ email });

        if (error) {
          requestError = getErrorMessage(error.value, t('auth.resetPassword.sendFailed'));
          return;
        }

        step = 'reset';
      } catch (error) {
        requestError = getErrorMessage(error, t('auth.resetPassword.sendFailedRetry'));
      } finally {
        requestLoading = false;
      }
    },
  });

  const resetForm = superForm(defaults(zod4(resetSchema)), {
    SPA: true,
    validators: zod4Client(resetSchema),
    validationMethod: 'oninput',
    multipleSubmits: 'prevent',
    resetForm: false,
    onSubmit() {
      resetLoading = true;
      resetError = '';
    },
    async onUpdate({ form }) {
      if (!form.valid) {
        resetLoading = false;
        return;
      }

      try {
        const { error } = await anchor.client.auth['reset-password'].post({
          email,
          newPassword: form.data.password,
          verificationCode: Number(form.data.verificationCode),
        });

        if (error) {
          resetError = getErrorMessage(error.value, t('auth.resetPassword.resetFailed'));
          return;
        }

        step = 'complete';
      } catch (error) {
        resetError = getErrorMessage(error, t('auth.resetPassword.resetFailedRetry'));
      } finally {
        resetLoading = false;
      }
    },
  });

  const { form: requestData, enhance: enhanceRequest } = requestForm;
  const { form: resetData, enhance: enhanceReset } = resetForm;
</script>

<svelte:head>
  <title>{t('auth.resetPassword.pageTitle')}</title>
  <meta name="description" content={t('auth.resetPassword.pageDescription')} />
</svelte:head>

<div class="flex min-h-svh items-center justify-center px-4 py-10">
  <Card.Root class="w-full max-w-[400px] rounded-xl! py-5 shadow-none">
    <Card.Header class="gap-1.5 px-5 text-center">
      {#if step === 'request'}
        <Card.Title class="text-xl">{t('auth.resetPassword.title')}</Card.Title>
        <Card.Description class="text-sm">
          {t('auth.resetPassword.subtitle')}
        </Card.Description>
      {:else if step === 'reset'}
        <Card.Title class="text-xl">{t('auth.resetPassword.checkInbox')}</Card.Title>
        <Card.Description class="text-sm">
          {t('auth.resetPassword.codeSentBefore')}
          <span class="text-foreground">{email}</span>{t('auth.resetPassword.codeSentAfter')}
        </Card.Description>
      {:else}
        <Card.Title class="text-xl">{t('auth.resetPassword.updated')}</Card.Title>
      {/if}
    </Card.Header>

    {#if step === 'request'}
      <form method="POST" use:enhanceRequest>
        <Card.Content class="space-y-2 px-5">
          <Form.Field form={requestForm} name="homeServer" class="space-y-1.5">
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
                    bind:value={$requestData.homeServer}
                    placeholder="novarum.me"
                    class="h-8 pl-8"
                    autocomplete="url"
                    spellcheck="false"
                  />
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          <Form.Field form={requestForm} name="email" class="space-y-1.5">
            <Form.Control>
              {#snippet children({ props })}
                <Form.Label class="text-muted-foreground text-xs"
                  >{t('auth.fields.email')}</Form.Label
                >
                <div class="relative">
                  <Mail
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    type="email"
                    bind:value={$requestData.email}
                    placeholder="alice@novarum.me"
                    class="h-8 pl-8"
                    autocomplete="email"
                  />
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          <Form.Button class="h-8 w-full" disabled={requestLoading}>
            {#if requestLoading}
              <LoaderCircle class="size-4 animate-spin" />
              <span>{t('auth.resetPassword.sendingCode')}</span>
            {:else}
              <span>{t('auth.resetPassword.sendCode')}</span>
            {/if}
          </Form.Button>

          {#if requestError}
            <p class="text-sm text-destructive" role="alert">{requestError}</p>
          {/if}

          <p class="text-muted-foreground mt-2.5 text-center text-xs">
            {t('auth.resetPassword.remember')}
            <a href={loginHref} class="cursor-pointer text-primary hover:underline"
              >{t('auth.register.signIn')}</a
            >
          </p>
        </Card.Content>
      </form>
    {:else if step === 'reset'}
      <form method="POST" use:enhanceReset>
        <Card.Content class="space-y-2 px-5">
          <Form.Field form={resetForm} name="verificationCode" class="space-y-1.5">
            <Form.Control>
              {#snippet children({ props })}
                <Form.Label class="text-muted-foreground text-xs"
                  >{t('auth.login.verificationCode')}</Form.Label
                >
                <div class="relative">
                  <KeyRound
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    bind:value={$resetData.verificationCode}
                    placeholder="000000"
                    class="h-8 pl-8 font-mono tracking-[0.3em]"
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    maxlength={6}
                    autofocus
                  />
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          <Form.Field form={resetForm} name="password" class="space-y-1.5">
            <Form.Control>
              {#snippet children({ props })}
                <Form.Label class="text-muted-foreground text-xs"
                  >{t('auth.resetPassword.newPassword')}</Form.Label
                >
                <div class="relative">
                  <Lock
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    type={showPassword ? 'text' : 'password'}
                    bind:value={$resetData.password}
                    placeholder={t('auth.register.passwordPlaceholder')}
                    class="h-8 px-8"
                    autocomplete="new-password"
                  />
                  <button
                    type="button"
                    onclick={() => (showPassword = !showPassword)}
                    class="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                    aria-label={showPassword
                      ? t('auth.register.hidePassword')
                      : t('auth.register.showPassword')}
                    tabindex="-1"
                  >
                    {#if showPassword}
                      <EyeOff class="size-4" />
                    {:else}
                      <Eye class="size-4" />
                    {/if}
                  </button>
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          <Form.Field form={resetForm} name="confirmPassword" class="space-y-1.5">
            <Form.Control>
              {#snippet children({ props })}
                <Form.Label class="text-muted-foreground text-xs"
                  >{t('auth.register.confirmPassword')}</Form.Label
                >
                <div class="relative">
                  <Lock
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    type={showPassword ? 'text' : 'password'}
                    bind:value={$resetData.confirmPassword}
                    placeholder={t('auth.register.confirmPassword')}
                    class="h-8 pl-8"
                    autocomplete="new-password"
                  />
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          <div class="flex gap-2">
            <Button
              type="button"
              variant="outline"
              class="size-8 shrink-0 p-0"
              onclick={() => {
                step = 'request';
                resetError = '';
              }}
              aria-label={t('common.back')}
            >
              <ArrowLeft class="size-4" />
            </Button>

            <Form.Button class="h-8 min-w-0 flex-1" disabled={resetLoading}>
              {#if resetLoading}
                <LoaderCircle class="size-4 animate-spin" />
                <span>{t('auth.resetPassword.updating')}</span>
              {:else}
                <span>{t('auth.resetPassword.update')}</span>
              {/if}
            </Form.Button>
          </div>

          {#if resetError}
            <p class="text-sm text-destructive" role="alert">{resetError}</p>
          {/if}

          <p class="text-muted-foreground mt-2.5 text-center text-xs">
            {t('auth.resetPassword.remember')}
            <a href={loginHref} class="cursor-pointer text-primary hover:underline"
              >{t('auth.register.signIn')}</a
            >
          </p>
        </Card.Content>
      </form>
    {:else}
      <Card.Content class="space-y-2 px-5">
        <div
          class="flex items-start gap-3 rounded-xl bg-success/10 p-3 text-sm text-success"
          role="status"
        >
          <CircleCheck class="mt-0.5 size-4 shrink-0" />
          <p>{t('auth.resetPassword.canSignIn')}</p>
        </div>
        <Button href={loginHref} class="h-8 w-full">{t('auth.resetPassword.returnToSignIn')}</Button
        >
      </Card.Content>
    {/if}
  </Card.Root>
</div>
