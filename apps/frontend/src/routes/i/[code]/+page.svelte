<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { anchor } from '#lib/anchor.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import { createAnchorClient, discoverAnchor, normalizeHomeServer } from '#lib/api.ts';
  import * as Card from '#lib/components/ui/card/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Users, LoaderCircle, Copy, Check, ArrowRight } from '@lucide/svelte';
  import AuthShell from '#lib/components/auth-shell.svelte';
  import { useSession } from '#lib/session.svelte.ts';

  type InviteState = {
    invite: {
      id: string;
      code: string;
      guildId: string;
      creatorId: string;
      createdAt: Date | string;
      expiresAt: Date | string | null;
    };
    guild: {
      id: string;
      name: string;
      description: string | null;
      avatarUrl: string | null;
      memberCount: number;
    };
  };

  const session = useSession();
  const raw = $derived(decodeInviteParam(page.params.code ?? ''));
  const atIdx = $derived(raw.lastIndexOf('@'));
  const rawInviteCode = $derived(atIdx !== -1 ? raw.slice(0, atIdx) : raw);
  const inviteCode = $derived(
    rawInviteCode.startsWith('$') ? rawInviteCode.slice(1) : rawInviteCode
  );
  const homeServer = $derived(atIdx !== -1 ? raw.slice(atIdx + 1) : raw);
  const normalizedHomeServer = $derived(normalizeHomeServer(homeServer));

  let loading = $state(true);
  let accepting = $state(false);
  let error = $state('');
  let invite = $state<InviteState | null>(null);
  let accepted = $state(false);
  let copied = $state(false);
  let userHomeServer = $state(anchor.homeServer);

  const inviteUrl = $derived(`${window.location.origin}/i/${raw}`);

  $effect(() => {
    if (inviteCode && homeServer) lookupInvite();
  });

  $effect(() => {
    if (!session.initialized) void session.refresh();
  });

  async function lookupInvite() {
    let inviteClient: ReturnType<typeof createAnchorClient>;

    try {
      inviteClient = createAnchorClient(await discoverAnchor(normalizedHomeServer));
    } catch {
      error = t('invite.discoverFailed');
      loading = false;
      return;
    }

    const result = await inviteClient.invite({ code: inviteCode }).get();

    if (result.error || !result.data || 'error' in result.data) {
      error = t('invite.invalid');
      loading = false;
      return;
    }

    invite = result.data;
    loading = false;
  }

  async function acceptInvite() {
    accepting = true;
    error = '';
    const remoteInvite = normalizedHomeServer !== userHomeServer;

    if (!session.user) {
      goto(`/login?redirect=${encodeURIComponent(`/i/${raw}`)}`);
      return;
    }

    if (remoteInvite) {
      try {
        await anchor.setHomeServer(userHomeServer);
      } catch {
        error = t('invite.discoverOwnFailed');
        accepting = false;
        return;
      }
    }

    const result = await anchor.client.invite.accept.post({
      code: inviteCode,
      ...(remoteInvite ? { homeserver: normalizedHomeServer } : {}),
    });
    const data = result.data as
      | { error?: string; guildId?: string; guild?: { id: string } }
      | null
      | undefined;

    if (result.error || !data || data.error) {
      const status =
        result.error && typeof result.error === 'object' && 'status' in result.error
          ? Number(result.error.status)
          : undefined;
      const errorValue =
        result.error && typeof result.error === 'object' && 'value' in result.error
          ? result.error.value
          : undefined;
      const err = data?.error
        ? String(data.error)
        : errorValue && typeof errorValue === 'object' && 'error' in errorValue
          ? String(errorValue.error)
          : t('invite.acceptFailed');

      if (
        status === 401 ||
        err.toLowerCase().includes('unauthorized') ||
        err.toLowerCase().includes('not authenticated') ||
        err.toLowerCase().includes('no session')
      ) {
        await goto(`/login?redirect=${encodeURIComponent(`/i/${raw}`)}`);
        return;
      }

      error = err;
      accepting = false;
      return;
    }

    accepted = true;
    const guildId = data.guildId ?? data.guild?.id;
    await goto(guildId ? `/guilds/${guildId}` : '/guilds');
  }

  async function copyInvite() {
    await navigator.clipboard.writeText(inviteUrl);
    copied = true;
    await new Promise((resolve) => setTimeout(resolve, 500));
    copied = false;
  }

  function decodeInviteParam(value: string) {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  function initialsFor(name: string) {
    return name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('')
      .slice(0, 2);
  }
</script>

<svelte:head>
  <title>{t('invite.pageTitle')}</title>
  <meta name="description" content={t('invite.pageDescription')} />
</svelte:head>

<AuthShell>
  {#if loading || !session.initialized}
    <Card.Root class="w-full max-w-md">
      <Card.Content class="py-16">
        <div class="flex flex-col items-center gap-4">
          <LoaderCircle class="size-8 animate-spin text-muted-foreground" />
          <p class="text-sm text-muted-foreground">{t('invite.lookingUp')}</p>
        </div>
      </Card.Content>
    </Card.Root>
  {:else if accepted}
    <Card.Root class="w-full max-w-md">
      <Card.Header class="space-y-3">
        <Card.Title class="text-2xl">{t('invite.joined')}</Card.Title>
        <Card.Description>
          {invite
            ? t('invite.redirectingTo', { guild: invite.guild.name })
            : t('invite.redirecting')}
        </Card.Description>
      </Card.Header>
    </Card.Root>
  {:else if error}
    <Card.Root class="w-full max-w-md">
      <Card.Header class="space-y-3">
        <Card.Title class="text-2xl">{t('invite.notFound')}</Card.Title>
        <Card.Description>{error}</Card.Description>
      </Card.Header>

      <Card.Content class="space-y-4">
        <p class="text-sm text-muted-foreground">
          {t('invite.notFoundHint')}
        </p>
      </Card.Content>

      <Card.Footer class="justify-center text-xs text-muted-foreground">
        <span>{t('invite.startOwn')}</span>
        <a
          href="/register"
          class="ml-1 font-medium text-foreground underline-offset-4 transition-colors hover:underline"
          >{t('invite.createAccount')}</a
        >
      </Card.Footer>
    </Card.Root>
  {:else if invite}
    <Card.Root class="w-full max-w-md">
      <Card.Header class="space-y-3">
        <div class="space-y-1 text-center mt-1.5">
          <Card.Title class="text-2xl">{t('invite.invited')}</Card.Title>
          <Card.Description>{t('invite.invitedHint')}</Card.Description>
        </div>
      </Card.Header>

      <Card.Content class="space-y-5">
        <div class="flex items-center gap-4 rounded-2xl bg-muted/60 px-4 py-3">
          <div
            class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-icon guild-icon bg-primary/20 text-link select-none"
          >
            {#if invite?.guild.avatarUrl}
              <img src={invite?.guild.avatarUrl} alt={invite?.guild.name} />
            {:else}
              <span class="text-sm font-semibold">
                {initialsFor(invite.guild.name)}
              </span>
            {/if}
          </div>
          <div class="min-w-0 flex-1">
            <p class="truncate font-medium">{invite.guild.name}</p>
            <p class="flex items-center gap-1 text-xs text-muted-foreground">
              <Users class="size-3" />
              <span>{t('invite.members', { count: invite.guild.memberCount })}</span>
              <span class="mx-1">·</span>
              <span>@{homeServer}</span>
            </p>
          </div>
        </div>

        <div class="grid gap-1.5">
          <label for="invite-link" class="text-xs font-medium text-foreground"
            >{t('invite.inviteLink')}</label
          >
          <div class="flex gap-2">
            <Input id="invite-link" value={inviteUrl} readonly class="font-mono text-xs" />
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t('invite.copyLink')}
              onclick={copyInvite}
            >
              {#if copied}
                <Check class="size-4" />
              {:else}
                <Copy class="size-4" />
              {/if}
            </Button>
          </div>
        </div>

        <Button class="w-full" size="lg" disabled={accepting} onclick={acceptInvite}>
          {#if accepting}
            <LoaderCircle class="size-4 animate-spin" />
            <span>{t('invite.joining')}</span>
          {:else}
            <span>{t('invite.accept')}</span>
            <ArrowRight class="size-4" />
          {/if}
        </Button>

        {#if error}
          <p class="text-sm text-destructive">{error}</p>
        {/if}
      </Card.Content>

      <Card.Footer class="justify-center text-xs text-muted-foreground">
        <span>{t('invite.notServer', { server: homeServer })}</span>
        <!--
          <button
            type="button"
            class="ml-1 font-medium text-foreground underline-offset-4 transition-colors hover:underline"
          >
            Sign in with a different account
          </button>
          -->
        <a
          href={`/register`}
          class="ml-1 font-medium text-foreground underline-offset-4 transition-colors hover:underline"
          >{t('invite.differentAccount')}</a
        >
      </Card.Footer>
    </Card.Root>
  {/if}
</AuthShell>
