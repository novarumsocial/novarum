<script lang="ts">
  let { loading }: { loading: boolean } = $props();
</script>

{#if loading}
  <span
    class="pointer-events-none absolute inset-x-px bottom-px h-0.5 overflow-hidden rounded-b-md"
    aria-hidden="true"
  >
    <span
      class="block h-full w-1/3 animate-input-progress bg-primary motion-reduce:w-full motion-reduce:animate-pulse"
    ></span>
  </span>
{/if}
