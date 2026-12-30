<script lang="ts">
  import { Check } from '@lucide/svelte';
  import { Slider } from '#lib/components/ui/slider/index.js';
  import { t } from '#lib/i18n.svelte.ts';
  import { accentPresets, settings } from '#lib/settings.svelte.ts';
</script>

<div class="grid gap-4">
  <div
    class="flex flex-wrap gap-2.5"
    role="group"
    aria-label={t('settings.appearance.accentPresets')}
  >
    {#each accentPresets as { name, hue } (hue)}
      {@const active = settings.value.accentHue === hue}
      {@const label = t(`settings.appearance.accent.${name}`)}
      <button
        type="button"
        class="swatch flex size-9 items-center justify-center rounded-full ring-ring ring-offset-2 ring-offset-card transition-transform duration-200 ease-spring outline-none hover:scale-110 focus-visible:ring-2 aria-pressed:ring-2"
        style:--swatch={hue}
        title={label}
        aria-label={label}
        aria-pressed={active}
        onclick={() => (settings.value.accentHue = hue)}
      >
        {#if active}
          <span class="rounded-full bg-primary p-0.5 text-primary-foreground">
            <Check class="size-3.5" />
          </span>
        {/if}
      </button>
    {/each}
  </div>
  <div class="hue">
    <Slider
      type="single"
      aria-label={t('settings.appearance.accentHue')}
      min={0}
      max={359}
      step={1}
      value={settings.value.accentHue}
      onValueChange={(hue) => (settings.value.accentHue = hue)}
    />
  </div>
</div>

<style>
  /* previews of --primary, --link and --accent as they'd look with the swatch's hue */
  .swatch {
    background: conic-gradient(
      from 270deg,
      oklch(from var(--primary) l c calc(var(--swatch) + 8)) 50%,
      oklch(from var(--link) l c calc(var(--swatch) - 18)) 0 75%,
      oklch(from var(--accent) l c var(--swatch)) 0
    );
  }

  /* starts at 8 because --primary sits 8 degrees past the hue */
  .hue :global([data-slot='slider-track']) {
    background: linear-gradient(
      to right in oklch longer hue,
      oklch(0.65 0.11 8),
      oklch(0.65 0.11 8)
    );
  }

  .hue :global([data-slot='slider-range']) {
    background: none;
  }
</style>
