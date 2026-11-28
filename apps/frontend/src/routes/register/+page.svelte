<script lang="ts">
  import { anchor } from '$lib/anchor.svelte';
  import { z } from 'zod';
  import { defaults, superForm } from 'sveltekit-superforms';
  import { zod4, zod4Client } from 'sveltekit-superforms/adapters';
  import { goto } from '$app/navigation';
  import { useSession } from '$lib/session.svelte';
  import * as Card from '$lib/components/ui/card/index.js';
  import Logo from '$lib/assets/favicon.svg';
  import * as Form from '$lib/components/ui/form/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import {
    Server,
    AtSign,
    User,
    Mail,
    Lock,
    Eye,
    EyeOff,
    ArrowRight,
    LoaderCircle,
    CircleCheck,
    Ticket,
  } from '@lucide/svelte';
  import ConstellationBackground from '$lib/components/constellation-background.svelte';
  import { page } from '$app/state';
  import { safeRedirect } from '$lib/safeRedirect';
  import SsoButtons from '$lib/components/sso-buttons.svelte';
  import { serverAuth } from '$lib/sso.svelte';
  import InputLoadingBar from '$lib/components/input-loading-bar.svelte';

  const redirectParam = page.url.searchParams.get('redirect');

  const registerSchema = z
    .object({
      username: z
        .string()
        .trim()
        .min(2, 'At least 2 characters.')
        .max(32, 'At most 32 characters.')
        .regex(/^[a-zA-Z0-9._]+$/, 'Letters, numbers, dots, underscores only.')
        .default(''),
      homeserver: z
        .string()
        .trim()
        .min(1, 'Pick a home server.')
        .regex(
          /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(:\d{1,5})?$/,
          'Enter a valid server address.'
        )
        .default(anchor.homeServer),
      displayName: z.string().trim().max(64, 'At most 64 characters.').default(''),
      email: z.email('Enter a valid email.').default(''),
      password: z.string().min(8, 'At least 8 characters.').default(''),
      confirmPassword: z.string().min(1, 'Confirm your password.').default(''),
      inviteCode: z.string().trim().max(64).default(''),
    })
    .refine((data) => data.password === data.confirmPassword, {
      path: ['confirmPassword'],
      message: "Passwords don't match.",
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

      await goto(redirectParam ? safeRedirect(redirectParam) : '/guilds');
    },
  });

  const { form: formData, enhance } = form;
  const server = serverAuth(() => $formData.homeserver);
  const passwordSignup = $derived(server.info?.passwordSignup ?? true);
  let handle = $derived(`@${$formData.username || 'username'}:${$formData.homeserver || 'server'}`);
</script>

<svelte:head>
  <title>novarum - register</title>
  <meta name="description" content="Create your novarum account" />
</svelte:head>

<div class="dark relative min-h-svh overflow-hidden bg-background">
  <ConstellationBackground class="absolute inset-0 h-full w-full" />

  <div
    class="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(130,175,235,0.10),transparent_58%)]"
  ></div>
  <div
    class="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_35%,rgba(0,0,0,0.6)_100%)]"
  ></div>

  <div class="absolute top-6 left-6 z-20 flex items-center gap-2.5 select-none">
    <div class="flex size-9 items-center justify-center bg-primary text-primary-foreground">
      <img src={Logo} alt="novarum" class="absolute size-5" />
    </div>
    <span class="text-lg font-semibold tracking-tight">novarum</span>
  </div>

  <div class="relative flex min-h-svh items-center justify-center p-4 py-10">
    <Card.Root
      class="w-full max-w-md border-white/10 bg-card/70 shadow-2xl shadow-black/50 ring-1 ring-white/5 backdrop-blur-xl"
    >
      <Card.Header class="space-y-3">
        <div class="space-y-1 mt-1.5 text-center">
          <Card.Title class="text-xl">Create your account</Card.Title>
          <Card.Description>
            Pick a home server and username - your handle works across the federation.
          </Card.Description>
        </div>
      </Card.Header>

      <Card.Content>
        <form method="POST" class="space-y-4" use:enhance>
          <div class="space-y-2">
            <div class={['grid grid-cols-1 gap-3', passwordSignup && 'sm:grid-cols-2']}>
              {#if passwordSignup}
                <Form.Field {form} name="username" class="space-y-1.5">
                  <Form.Control>
                    {#snippet children({ props })}
                      <Form.Label>Username <span class="text-destructive">*</span></Form.Label>
                      <div class="relative">
                        <AtSign
                          class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                        />
                        <Input
                          {...props}
                          bind:value={$formData.username}
                          placeholder="alice"
                          class="pl-8"
                          autocomplete="username"
                          spellcheck="false"
                          autocapitalize="none"
                        />
                      </div>
                    {/snippet}
                  </Form.Control>
                  <Form.FieldErrors class="text-xs" />
                </Form.Field>
              {/if}

              <Form.Field {form} name="homeserver" class="space-y-1.5">
                <Form.Control>
                  {#snippet children({ props })}
                    <Form.Label>Home server <span class="text-destructive">*</span></Form.Label>
                    <div class="relative">
                      <Server
                        class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                      />

                      <Input
                        {...props}
                        bind:value={$formData.homeserver}
                        placeholder="novarum.me"
                        class="pl-8"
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
            </div>

            {#if passwordSignup}
              <p class="text-xs text-muted-foreground">
                Handle preview: <span class="font-mono text-foreground">{handle}</span>
              </p>
            {/if}
          </div>

          {#if passwordSignup}
            <Form.Field {form} name="displayName" class="space-y-1.5">
              <Form.Control>
                {#snippet children({ props })}
                  <Form.Label>
                    Display name <span class="text-muted-foreground">(optional)</span>
                  </Form.Label>
                  <div class="relative">
                    <User
                      class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      {...props}
                      bind:value={$formData.displayName}
                      placeholder="Alice"
                      class="pl-8"
                      autocomplete="nickname"
                      maxlength={64}
                    />
                  </div>
                {/snippet}
              </Form.Control>
              <Form.FieldErrors class="text-xs" />
            </Form.Field>

            <Form.Field {form} name="email" class="space-y-1.5">
              <Form.Control>
                {#snippet children({ props })}
                  <Form.Label>Email <span class="text-destructive">*</span></Form.Label>
                  <div class="relative">
                    <Mail
                      class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      {...props}
                      type="email"
                      bind:value={$formData.email}
                      placeholder="you@example.com"
                      class="pl-8"
                      autocomplete="email"
                    />
                  </div>
                {/snippet}
              </Form.Control>
              <Form.FieldErrors class="text-xs" />
            </Form.Field>

            <Form.Field {form} name="password" class="space-y-1.5">
              <Form.Control>
                {#snippet children({ props })}
                  <Form.Label>Password <span class="text-destructive">*</span></Form.Label>
                  <div class="relative">
                    <Lock
                      class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      {...props}
                      type={showPassword ? 'text' : 'password'}
                      bind:value={$formData.password}
                      placeholder="At least 8 characters"
                      class="pl-8 pr-8"
                      autocomplete="new-password"
                    />
                    <button
                      type="button"
                      onclick={() => (showPassword = !showPassword)}
                      class="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      tabindex={-1}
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
              {#if $formData.password.length >= 8}
                <p class="flex items-center gap-1 text-xs text-emerald-400">
                  <CircleCheck class="size-3" />Looks good
                </p>
              {/if}
            </Form.Field>

            <Form.Field {form} name="confirmPassword" class="space-y-1.5">
              <Form.Control>
                {#snippet children({ props })}
                  <Form.Label>Confirm password <span class="text-destructive">*</span></Form.Label>
                  <div class="relative">
                    <Lock
                      class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      {...props}
                      type={showPassword ? 'text' : 'password'}
                      bind:value={$formData.confirmPassword}
                      placeholder="Re-enter your password"
                      class="pl-8"
                      autocomplete="new-password"
                    />
                  </div>
                {/snippet}
              </Form.Control>
              <Form.FieldErrors class="text-xs" />
              {#if $formData.confirmPassword && $formData.confirmPassword === $formData.password}
                <p class="flex items-center gap-1 text-xs text-emerald-400">
                  <CircleCheck class="size-3" />Matches
                </p>
              {/if}
            </Form.Field>

            {#if server.info?.inviteOnly}
              <Form.Field {form} name="inviteCode" class="space-y-1.5">
                <Form.Control>
                  {#snippet children({ props })}
                    <Form.Label>Invite code <span class="text-destructive">*</span></Form.Label>
                    <div class="relative">
                      <Ticket
                        class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        {...props}
                        bind:value={$formData.inviteCode}
                        placeholder="From the server's admins"
                        class="pl-8"
                        autocomplete="off"
                        spellcheck="false"
                        autocapitalize="none"
                      />
                    </div>
                  {/snippet}
                </Form.Control>
                <p class="text-xs text-muted-foreground">
                  {$formData.homeserver} is invite-only.
                </p>
                <Form.FieldErrors class="text-xs" />
              </Form.Field>
            {/if}

            <Form.Button class="w-full" size="lg" disabled={loading}>
              {#if loading}
                <LoaderCircle class="size-4 animate-spin" />
                <span>Creating account…</span>
              {:else}
                <span>Create account</span>
                <ArrowRight class="size-4" />
              {/if}
            </Form.Button>
          {:else}
            <p class="text-sm text-muted-foreground">
              {$formData.homeserver} only creates accounts through single sign-on.
            </p>
          {/if}

          {#if submitError}
            <p class="text-sm text-destructive">{submitError}</p>
          {/if}
        </form>

        <SsoButtons
          homeServer={$formData.homeserver}
          providers={server.info?.providers ?? []}
          redirect={redirectParam ? safeRedirect(redirectParam) : '/guilds'}
        />
      </Card.Content>

      <Card.Footer class="justify-center text-xs text-muted-foreground">
        <span>Already have an account?</span>
        <a
          href="/login"
          class="ml-1 font-medium text-foreground underline-offset-4 transition-colors hover:underline"
          >Sign in</a
        >
      </Card.Footer>
    </Card.Root>
  </div>
</div>
