<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { anchor } from '#lib/anchor.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import { useSession } from '#lib/session.svelte.ts';
  import { clearSignOn, pendingSignOn } from '#lib/sso.svelte.ts';
  import { gotoRedirect } from '#lib/safeRedirect.ts';
  import * as Card from '#lib/components/ui/card/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import ConstellationBackground from '#lib/components/constellation-background.svelte';
  import Logo from '#lib/assets/favicon.svg';
  import { LoaderCircle } from '@lucide/svelte';

  const session = useSession();
  const code = page.url.searchParams.get('code');
  const pending = pendingSignOn();
  const next = pending?.redirect ?? null;

  let error = $state(page.url.searchParams.get('error') ?? '');
  let signup = $state<{ provider: string; email: string | null } | null>(null);
  let username = $state('');
  let displayName = $state('');
  let loading = $state(false);
  const usernameValid = $derived(/^[a-zA-Z0-9._]{2,32}$/.test(username));

  onMount(async () => {
    if (error) return clearSignOn();
    if (!code || !pending) {
      error = t('auth.sso.startedElsewhere');
      return;
    }

    const result = await session.finishSignOn(code, pending.verifier);
    if (!result.ok) {
      error = result.error;
      return clearSignOn();
    }
    if (result.result.status === 'signup') {
      signup = result.result;
      username = result.result.username ?? '';
      displayName = result.result.displayName ?? '';
      return;
    }
    clearSignOn();
    await gotoRedirect(next);
  });

  async function createAccount(event: SubmitEvent) {
    event.preventDefault();
    if (!usernameValid) return;
    loading = true;
    error = '';
    const result = await session.signOnSignup({
      code: code!,
      verifier: pending!.verifier,
      username,
      displayName: displayName.trim() || undefined,
    });
    loading = false;
    if (!result.ok) {
      error = result.error;
      return;
    }
    clearSignOn();
    await gotoRedirect(next);
  }
</script>

<svelte:head>
  <title>{t('auth.sso.pageTitle')}</title>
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
      {#if signup}
        <Card.Header class="mt-1.5 space-y-1 text-center">
          <Card.Title class="text-xl">{t('auth.sso.chooseHandle')}</Card.Title>
          <Card.Description>
            {signup.email
              ? t('auth.sso.signedInAs', { provider: signup.provider, email: signup.email })
              : t('auth.sso.signedIn', { provider: signup.provider })}
          </Card.Description>
        </Card.Header>
        <Card.Content>
          <form class="space-y-5" onsubmit={createAccount}>
            <div class="space-y-2">
              <Label for="sso-username">{t('auth.sso.handle')}</Label>
              <label
                class="flex h-8 w-full cursor-text items-center border border-input bg-background/40 px-2.5 text-xs transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/50 has-[[aria-invalid=true]]:border-destructive dark:bg-input/30"
              >
                <span class="text-muted-foreground">@</span>
                <span class="inline-grid min-w-0">
                  <span class="invisible col-start-1 row-start-1 whitespace-pre" aria-hidden="true"
                    >{username || t('auth.sso.usernamePlaceholder')}</span
                  >
                  <input
                    id="sso-username"
                    bind:value={username}
                    size={1}
                    class="col-start-1 row-start-1 w-full min-w-0 bg-transparent outline-none placeholder:text-muted-foreground"
                    placeholder={t('auth.sso.usernamePlaceholder')}
                    autocomplete="username"
                    autocapitalize="none"
                    spellcheck="false"
                    maxlength={32}
                    aria-invalid={username !== '' && !usernameValid}
                    aria-describedby="sso-username-rules"
                  />
                </span>
                <span class="min-w-0 truncate text-muted-foreground">:{anchor.homeServer}</span>
              </label>
              <p
                id="sso-username-rules"
                class={[
                  'text-xs transition-colors',
                  username !== '' && !usernameValid ? 'text-destructive' : 'text-muted-foreground',
                ]}
              >
                {t('auth.sso.handleRules')}
              </p>
            </div>

            <div class="space-y-2">
              <div class="flex items-baseline justify-between">
                <Label for="sso-display-name">{t('auth.register.displayName')}</Label>
                <span class="text-xs text-muted-foreground">{t('auth.sso.optional')}</span>
              </div>
              <Input
                id="sso-display-name"
                bind:value={displayName}
                class="bg-background/40"
                placeholder={username || t('auth.sso.displayNamePlaceholder')}
                maxlength={64}
              />
            </div>

            <Button type="submit" class="w-full" size="lg" disabled={loading || !usernameValid}>
              {#if loading}
                <LoaderCircle class="size-4 animate-spin" />
                <span>{t('auth.register.creating')}</span>
              {:else}
                <span>{t('auth.register.createAccount')}</span>
              {/if}
            </Button>
            {#if error}
              <p class="text-sm text-destructive">{error}</p>
            {/if}
          </form>
        </Card.Content>
      {:else if error}
        <Card.Header class="text-center">
          <Card.Title class="text-xl">{t('auth.sso.failed')}</Card.Title>
          <Card.Description>{error}</Card.Description>
        </Card.Header>
        <Card.Footer class="justify-center">
          <Button href="/login" variant="outline">{t('auth.login.backToSignIn')}</Button>
        </Card.Footer>
      {:else}
        <Card.Content class="flex items-center justify-center gap-2 py-10 text-muted-foreground">
          <LoaderCircle class="size-4 animate-spin" />
          <span class="text-sm">{t('auth.sso.signingIn')}</span>
        </Card.Content>
      {/if}
    </Card.Root>
  </div>
</div>
