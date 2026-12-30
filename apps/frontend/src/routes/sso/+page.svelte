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
  import AuthShell from '#lib/components/auth-shell.svelte';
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

<AuthShell>
  <Card.Root class="w-full max-w-md">
    {#if signup}
      <Card.Header class="mt-1.5 space-y-1 text-center">
        <Card.Title class="text-2xl">{t('auth.sso.chooseHandle')}</Card.Title>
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
        <Card.Title class="text-2xl">{t('auth.sso.failed')}</Card.Title>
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
</AuthShell>
