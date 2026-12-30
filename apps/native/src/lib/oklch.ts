// Native-only: turns the web theme's colors into ones React Native can read, for any accent hue.
// Used by scripts/sync-theme.ts for the default hue and by theme.ts for the one picked in settings.
import { modeOklch, modeRgb, parse, useMode as registerMode } from 'culori/fn';
import { z } from 'zod';

const toOklch = registerMode(modeOklch);
const toRgb = registerMode(modeRgb);

const colorSchema = z.object({
  r: z.number(),
  g: z.number(),
  b: z.number(),
  alpha: z.number().default(1),
});
const channel = (value: number) => Math.round(Math.min(Math.max(value, 0), 1) * 255);

// `var(--hue)` and `calc(var(--hue) + 8)` are the only forms layout.css uses
const read = (css: string, hue: number) =>
  colorSchema.safeParse(
    toRgb(
      parse(
        css.replace(/calc\(var\(--hue\) ([+-]) (\d+)\)|var\(--hue\)/g, (_, sign = '+', shift = 0) =>
          String(hue + Number(`${sign}${shift}`))
        )
      )
    )
  );

// null for greys, which have no hue
export const hueOf = (css: string) => toOklch(parse(css))?.h ?? null;

// React Native gets "R G B" with no alpha, so a see-through token (the dark theme's white-at-10% borders) is
// blended over the background here; otherwise it would come out solid white
export function convert(css: string, hue: number, background: string) {
  const color = read(css, hue);
  if (!color.success) return null; // not a color, e.g. --radius
  const { r, g, b, alpha } = color.data;
  const under = read(background, hue).data ?? { r: 0, g: 0, b: 0 };
  const mix = (top: number, bottom: number) => channel(top * alpha + bottom * (1 - alpha));
  const rgb = [mix(r, under.r), mix(g, under.g), mix(b, under.b)];
  return {
    channels: rgb.join(' '),
    hex: `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`,
  };
}
