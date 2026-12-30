<script lang="ts">
  // The logo as a landscape: first light on the horizon, glints on the water below.
  const glints = [
    { y: 612, width: 900 },
    { y: 664, width: 640 },
    { y: 716, width: 760 },
    { y: 768, width: 380 },
  ];
</script>

<div class="sky absolute inset-0" aria-hidden="true">
  <svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" class="size-full">
    <defs>
      <radialGradient id="dawn-glow">
        <stop offset="0" stop-color="var(--dawn-glow)" stop-opacity="0.75" />
        <stop offset="0.5" stop-color="var(--dawn-glow)" stop-opacity="0.22" />
        <stop offset="1" stop-color="var(--dawn-glow)" stop-opacity="0" />
      </radialGradient>
    </defs>

    <ellipse class="glow" cx="720" cy="570" rx="760" ry="430" fill="url(#dawn-glow)" />
    <rect x="-1000" y="570" width="3440" height="1400" fill="var(--dawn-water)" />
    {#each glints as { y, width }, i (y)}
      <rect
        class="glint"
        style:animation-delay="{i * 600}ms"
        x={720 - width / 2}
        {y}
        {width}
        height="6"
        rx="3"
        fill="var(--dawn-glow)"
        fill-opacity={0.32 - i * 0.07}
      />
    {/each}
  </svg>
</div>

<style>
  .sky {
    background: linear-gradient(
      in oklab,
      var(--dawn-high),
      var(--dawn-mid) 38%,
      var(--dawn-low) 64%
    );
  }

  .glow {
    animation: rise 1.6s cubic-bezier(0.16, 1, 0.3, 1) both;
  }

  .glint {
    transform-box: fill-box;
    transform-origin: center;
    animation: drift 7s ease-in-out infinite alternate;
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(160px);
    }
  }

  @keyframes drift {
    to {
      transform: scaleX(0.85);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .glow,
    .glint {
      animation: none;
    }
  }
</style>
