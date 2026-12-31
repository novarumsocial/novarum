<script lang="ts">
  import { chat } from '#lib/chat-state.svelte.ts';
  import { realtime } from '#lib/realtime.svelte.ts';
  import { useSession } from '#lib/session.svelte.ts';
  import type { Author } from '#lib/types/chat.ts';
  import { everyonePattern, isUrl, linkTarget, urlPattern } from '#lib/utils.ts';
  import ProfileCard from './profile-card.svelte';

  let { content, links = false }: { content: string; links?: boolean } = $props();
  let session = useSession();

  type Part = { text: string; url?: boolean; mention?: boolean; unicode?: string };

  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const handlePattern =
    /(?<![a-zA-Z0-9._])@[a-zA-Z0-9._]+:[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?/;
  const mentionPattern = new RegExp(`(${handlePattern.source}|${everyonePattern.source})`, 'g');
  const parts = $derived(
    content.split(urlPattern).flatMap<Part>((text) => {
      if (links && isUrl(text)) return [{ text, url: true }];

      return text.split(mentionPattern).flatMap<Part>((part) =>
        /^@([a-zA-Z0-9._]+:[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?|everyone)$/.test(part)
          ? [{ text: part, mention: true }]
          : [...segmenter.segment(part)].reduce<Part[]>((merged, { segment }) => {
              const unicode = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(
                segment
              )
                ? [...segment]
                    .map((character) => character.codePointAt(0)!.toString(16).toUpperCase())
                    .join('-')
                : undefined;
              const last = merged.at(-1);
              // plain text shares one node: one per character makes long messages slow to show
              if (last && !last.unicode && !unicode) last.text += segment;
              else merged.push({ text: segment, unicode });
              return merged;
            }, [])
      );
    })
  );

  $effect(() => {
    realtime.queryEmojis(parts.flatMap((part) => (part.unicode ? [part.unicode] : [])));
  });

  function mentionClass(text: string) {
    const self =
      text === '@everyone' || text === `@${session.user!.username}:${session.user!.homeserver}`;
    return `${self ? 'bg-link/25' : 'bg-link/12'} rounded-[3px] px-0.5 font-medium text-link transition-colors hover:bg-link/30`;
  }

  function mentionUser(mention: string): Author {
    const [username, server] = mention.slice(1).split(':');
    const member = chat.members.find(
      (member) =>
        member.username.toLowerCase() === username.toLowerCase() &&
        member.server.toLowerCase() === server.toLowerCase()
    );

    return (
      member ?? {
        userId: '',
        username,
        server,
        displayName: null,
        avatarUrl: null,
        bannerUrl: null,
        about: null,
        isBot: false,
        avatarColor: 'bg-primary',
        speakingRingColor: null,
      }
    );
  }
</script>

{#each parts as part, index (index)}
  {#if part.url}
    <a
      href={part.text}
      target={linkTarget(part.text)}
      rel="noreferrer"
      class="text-link underline underline-offset-2 transition-colors hover:text-link/80"
      >{part.text}</a
    >
  {:else if part.mention}
    {#if links && part.text !== '@everyone'}
      <ProfileCard user={mentionUser(part.text)}>
        <span class={mentionClass(part.text)}>{part.text}</span>
      </ProfileCard>
    {:else}
      <span class={mentionClass(part.text)}>{part.text}</span>
    {/if}
  {:else if part.unicode && realtime.emojiUrls[part.unicode]}
    <img
      src={realtime.emojiUrls[part.unicode]}
      alt={part.text}
      title={part.text}
      class="inline-block size-[1.35em] object-contain align-[-0.25em]"
    />
  {:else}
    {part.text}
  {/if}
{/each}
