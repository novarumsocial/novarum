<script lang="ts">
  import { page } from '$app/state';
  import { anchor } from '#lib/anchor.svelte.ts';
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
    .min(1, 'Pick a home server.')
    .regex(
      /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(:\d{1,5})?$/,
      'Enter a valid server address.'
    );

  const requestSchema = z.object({
    homeServer: homeServerSchema.default(anchor.homeServer),
    email: z.email('Enter a valid email.').default(''),
  });

  const resetSchema = z
    .object({
      verificationCode: z
        .string()
        .regex(/^\d{6}$/, 'Enter the 6-digit code.')
        .default(''),
      password: z.string().min(8, 'At least 8 characters.').default(''),
      confirmPassword: z.string().min(1, 'Confirm your password.').default(''),
    })
    .refine((data) => data.password === data.confirmPassword, {
      path: ['confirmPassword'],
      message: "Passwords don't match.",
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
          requestError = getErrorMessage(error.value, 'Could not send the reset code.');
          return;
        }

        step = 'reset';
      } catch (error) {
        requestError = getErrorMessage(error, 'Could not send the reset code. Try again.');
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
          resetError = getErrorMessage(error.value, 'Could not reset your password.');
          return;
        }

        step = 'complete';
      } catch (error) {
        resetError = getErrorMessage(error, 'Could not reset your password. Try again.');
      } finally {
        resetLoading = false;
      }
    },
  });

  const { form: requestData, enhance: enhanceRequest } = requestForm;
  const { form: resetData, enhance: enhanceReset } = resetForm;
</script>

<svelte:head>
  <title>novarum - reset password</title>
  <meta name="description" content="Reset your novarum account password" />
</svelte:head>

<div class="flex min-h-svh items-center justify-center px-4 py-10">
  <Card.Root class="w-full max-w-[400px] rounded-xl! py-5 shadow-none">
    <Card.Header class="gap-1.5 px-5 text-center">
      {#if step === 'request'}
        <Card.Title class="text-xl">Reset your password</Card.Title>
        <Card.Description class="text-sm">
          Enter your account email and a 6-digit code will be sent to you.
        </Card.Description>
      {:else if step === 'reset'}
        <Card.Title class="text-xl">Check your inbox</Card.Title>
        <Card.Description class="text-sm">
          Enter the code sent to <span class="text-foreground">{email}</span>. It expires in 10
          minutes.
        </Card.Description>
      {:else}
        <Card.Title class="text-xl">Password updated!</Card.Title>
      {/if}
    </Card.Header>

    {#if step === 'request'}
      <form method="POST" use:enhanceRequest>
        <Card.Content class="space-y-2 px-5">
          <Form.Field form={requestForm} name="homeServer" class="space-y-1.5">
            <Form.Control>
              {#snippet children({ props })}
                <Form.Label class="text-muted-foreground text-xs">Home server</Form.Label>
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
                <Form.Label class="text-muted-foreground text-xs">Email</Form.Label>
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
              <span>Sending code...</span>
            {:else}
              <span>Send reset code</span>
            {/if}
          </Form.Button>

          {#if requestError}
            <p class="text-sm text-destructive" role="alert">{requestError}</p>
          {/if}

          <p class="text-muted-foreground mt-2.5 text-center text-xs">
            Remember your password? <a
              href={loginHref}
              class="cursor-pointer text-primary hover:underline">Sign in</a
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
                <Form.Label class="text-muted-foreground text-xs">Verification code</Form.Label>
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
                <Form.Label class="text-muted-foreground text-xs">New password</Form.Label>
                <div class="relative">
                  <Lock
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    type={showPassword ? 'text' : 'password'}
                    bind:value={$resetData.password}
                    placeholder="At least 8 characters"
                    class="h-8 px-8"
                    autocomplete="new-password"
                  />
                  <button
                    type="button"
                    onclick={() => (showPassword = !showPassword)}
                    class="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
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
                <Form.Label class="text-muted-foreground text-xs">Confirm password</Form.Label>
                <div class="relative">
                  <Lock
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    type={showPassword ? 'text' : 'password'}
                    bind:value={$resetData.confirmPassword}
                    placeholder="Confirm password"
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
              aria-label="Back"
            >
              <ArrowLeft class="size-4" />
            </Button>

            <Form.Button class="h-8 min-w-0 flex-1" disabled={resetLoading}>
              {#if resetLoading}
                <LoaderCircle class="size-4 animate-spin" />
                <span>Updating password...</span>
              {:else}
                <span>Update password</span>
              {/if}
            </Form.Button>
          </div>

          {#if resetError}
            <p class="text-sm text-destructive" role="alert">{resetError}</p>
          {/if}

          <p class="text-muted-foreground mt-2.5 text-center text-xs">
            Remember your password? <a
              href={loginHref}
              class="cursor-pointer text-primary hover:underline">Sign in</a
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
          <p>You can now sign in with your new password.</p>
        </div>
        <Button href={loginHref} class="h-8 w-full">Return to sign in</Button>
      </Card.Content>
    {/if}
  </Card.Root>
</div>
