<script lang="ts">
  import { anchor } from '#lib/anchor.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import { z } from 'zod';
  import { defaults, superForm } from 'sveltekit-superforms';
  import { zod4, zod4Client } from 'sveltekit-superforms/adapters';
  import { useSession } from '#lib/session.svelte.ts';
  import * as Card from '#lib/components/ui/card/index.js';
  import * as Form from '#lib/components/ui/form/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import {
    Server,
    AtSign,
    User,
    Mail,
    Lock,
    Eye,
    EyeOff,
    LoaderCircle,
    Ticket,
  } from '@lucide/svelte';
  import { page } from '$app/state';
  import { gotoRedirect, safeRedirect } from '#lib/safeRedirect.ts';
  import SsoButtons from '#lib/components/sso-buttons.svelte';
  import { serverAuth } from '#lib/sso.svelte.ts';
  import InputLoadingBar from '#lib/components/input-loading-bar.svelte';
  import AuthShell from '#lib/components/auth-shell.svelte';

  const redirectParam = page.url.searchParams.get('redirect');

  const registerSchema = z
    .object({
      username: z
        .string()
        .trim()
        .min(2, t('auth.validation.usernameMin'))
        .max(32, t('auth.validation.usernameMax'))
        .regex(/^[a-zA-Z0-9._]+$/, t('auth.validation.usernameFormat'))
        .default(''),
      homeserver: z
        .string()
        .trim()
        .min(1, t('auth.validation.pickServer'))
        .regex(
          /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(:\d{1,5})?$/,
          t('auth.validation.serverInvalid')
        )
        .default(anchor.homeServer),
      displayName: z.string().trim().max(64, t('auth.validation.displayNameMax')).default(''),
      email: z.email(t('auth.validation.emailInvalid')).default(''),
      password: z.string().min(8, t('auth.validation.passwordMin')).default(''),
      confirmPassword: z.string().min(1, t('auth.validation.confirmRequired')).default(''),
      inviteCode: z.string().trim().max(64).default(''),
    })
    .refine((data) => data.password === data.confirmPassword, {
      path: ['confirmPassword'],
      message: t('auth.validation.passwordMismatch'),
    });

  let loading = $state(false);
  let showPassword = $state(false);
  let submitError = $state('');
  const session = useSession();

  const form = superForm(defaults(zod4(registerSchema)), {
    SPA: true,
    validators: zod4Client(registerSchema),
    validationMethod: 'oninput',
    multipleSubmits: 'prevent',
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

      const result = await session.signup({
        homeServer: updatedForm.data.homeserver,
        username: updatedForm.data.username,
        displayName: updatedForm.data.displayName,
        email: updatedForm.data.email,
        password: updatedForm.data.password,
        inviteCode: updatedForm.data.inviteCode,
      });

      if (!result.ok) {
        submitError = result.error;
        loading = false;
        return;
      }

      await gotoRedirect(redirectParam);
    },
  });

  const { form: formData, enhance } = form;
  const server = serverAuth(() => $formData.homeserver);
  const passwordSignup = $derived(server.info?.passwordSignup ?? true);
</script>

<svelte:head>
  <title>{t('auth.register.pageTitle')}</title>
  <meta name="description" content={t('auth.register.pageDescription')} />
</svelte:head>

<AuthShell>
  <Card.Root class="w-full max-w-[400px] rounded-xl! py-5 shadow-none">
    <Card.Header class="gap-1.5 px-5 text-center">
      <Card.Title class="text-xl">{t('auth.register.title')}</Card.Title>
      <Card.Description class="text-sm">{t('auth.register.formSubtitle')}</Card.Description>
    </Card.Header>

    <form method="POST" use:enhance>
      <Card.Content class="space-y-2 px-5">
        <Form.Field {form} name="homeserver" class="space-y-1.5">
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
                  bind:value={$formData.homeserver}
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

        {#if passwordSignup}
          <Form.Field {form} name="email" class="space-y-1.5">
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
                    bind:value={$formData.email}
                    placeholder="alice@novarum.me"
                    class="h-8 pl-8"
                    autocomplete="email"
                  />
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
                <Form.Label class="text-muted-foreground text-xs"
                  >{t('auth.fields.password')}</Form.Label
                >
                <div class="relative">
                  <Lock
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    type={showPassword ? 'text' : 'password'}
                    bind:value={$formData.password}
                    placeholder={t('auth.register.passwordPlaceholder')}
                    class="h-8 pr-8 pl-8"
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

          <Form.Field {form} name="confirmPassword" class="space-y-1.5">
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
                    bind:value={$formData.confirmPassword}
                    placeholder={t('auth.register.confirmPassword')}
                    class="h-8 pl-8"
                    autocomplete="new-password"
                  />
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          <Form.Field {form} name="displayName" class="space-y-1.5">
            <Form.Control>
              {#snippet children({ props })}
                <Form.Label class="text-muted-foreground text-xs">
                  {t('auth.register.displayName')}
                  <span class="font-normal">{t('auth.register.optional')}</span>
                </Form.Label>
                <div class="relative">
                  <User
                    class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    {...props}
                    bind:value={$formData.displayName}
                    placeholder={t('auth.register.displayNamePlaceholder')}
                    class="h-8 pl-8"
                    autocomplete="nickname"
                    maxlength={64}
                  />
                </div>
              {/snippet}
            </Form.Control>
            <Form.FieldErrors class="text-xs" />
          </Form.Field>

          {#if server.info?.inviteOnly}
            <Form.Field {form} name="inviteCode" class="space-y-1.5">
              <Form.Control>
                {#snippet children({ props })}
                  <Form.Label class="text-muted-foreground text-xs"
                    >{t('auth.register.inviteCode')}</Form.Label
                  >
                  <div class="relative">
                    <Ticket
                      class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      {...props}
                      bind:value={$formData.inviteCode}
                      placeholder={t('auth.register.inviteCodePlaceholder')}
                      class="h-8 pl-8"
                      autocomplete="off"
                      spellcheck="false"
                      autocapitalize="none"
                    />
                  </div>
                {/snippet}
              </Form.Control>
              <p class="text-xs text-muted-foreground">
                {t('auth.register.inviteOnly', { server: $formData.homeserver })}
              </p>
              <Form.FieldErrors class="text-xs" />
            </Form.Field>
          {/if}

          <Form.Button class="h-8 w-full my-1" disabled={loading}>
            {#if loading}
              <LoaderCircle class="size-4 animate-spin" />
              <span>{t('auth.register.creating')}</span>
            {:else}
              <span>{t('auth.login.register')}</span>
            {/if}
          </Form.Button>
        {:else}
          <p class="text-sm text-muted-foreground">
            {t('auth.register.ssoOnly', { server: $formData.homeserver })}
          </p>
        {/if}

        {#if submitError}
          <p class="text-sm text-destructive">{submitError}</p>
        {/if}

        <SsoButtons
          homeServer={$formData.homeserver}
          providers={server.info?.providers ?? []}
          redirect={safeRedirect(redirectParam)}
        />

        <p class="text-muted-foreground mt-2 text-center text-xs">
          {t('auth.register.haveAccount')}
          <a href="/login" class="cursor-pointer text-primary hover:underline"
            >{t('auth.register.logIn')}</a
          >
        </p>
      </Card.Content>
    </form>
  </Card.Root>
</AuthShell>
