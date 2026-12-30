<script lang="ts">
  import type { Attachment } from '#lib/types/chat.ts';
  import {
    Download,
    Eye,
    File,
    FileArchive,
    FileCode,
    FileSpreadsheet,
    FileText,
  } from '@lucide/svelte';
  import { formatBytes } from '#lib/utils.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let { attachment, onview }: { attachment: Attachment; onview: () => void } = $props();

  const kinds = [
    { icon: FileArchive, extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'] },
    { icon: FileSpreadsheet, extensions: ['csv', 'tsv', 'xls', 'xlsx', 'ods'] },
    { icon: FileText, extensions: ['pdf', 'txt', 'md', 'doc', 'docx', 'odt', 'rtf'] },
    {
      icon: FileCode,
      extensions: ['js', 'ts', 'json', 'py', 'rs', 'go', 'c', 'cpp', 'h', 'java', 'sh', 'html'],
    },
  ];

  const extension = $derived(
    attachment.filename.includes('.') ? attachment.filename.split('.').pop()!.toLowerCase() : ''
  );
  const Icon = $derived(kinds.find((kind) => kind.extensions.includes(extension))?.icon ?? File);
  const pdf = $derived(attachment.contentType === 'application/pdf');
</script>

<svelte:element
  this={pdf ? 'button' : 'a'}
  {...pdf
    ? { type: 'button', onclick: onview }
    : { href: attachment.url, target: '_blank', rel: 'noreferrer', download: attachment.filename }}
  aria-label={t(pdf ? 'chat.attachments.viewFile' : 'chat.attachments.downloadFile', {
    name: attachment.filename,
  })}
  class="group flex min-w-0 cursor-pointer items-center gap-3 border border-border bg-card/60 p-2.5 pr-3 text-left transition-colors hover:border-primary/50 hover:bg-card"
>
  <div class="flex size-9 shrink-0 items-center justify-center bg-primary/10 text-primary">
    <Icon class="size-[18px]" />
  </div>
  <div class="min-w-0 flex-1">
    <p class="truncate text-sm font-medium">{attachment.filename}</p>
    <p class="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
      {extension || t('chat.attachments.fileType')} · {formatBytes(attachment.size)}
    </p>
  </div>
  {#if pdf}
    <Eye class="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
  {:else}
    <Download
      class="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
    />
  {/if}
</svelte:element>
