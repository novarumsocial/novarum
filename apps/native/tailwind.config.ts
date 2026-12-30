import type { Config } from 'tailwindcss';
import { hairlineWidth } from 'nativewind/theme';
import theme from './theme.generated.json';

// Every color from the web theme as `rgb(var(--name) / alpha)`, so `bg-primary/10` works like on the web.
const colors = Object.fromEntries(
  Object.keys(theme).map((name) => [name, `rgb(var(--${name}) / <alpha-value>)`])
);

export default {
  darkMode: 'class',
  content: ['./src/**/*.{ts,tsx}'],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors,
      borderWidth: { hairline: hairlineWidth() },
      // the web's scale (`--radius: 0.75rem` in layout.css). `icon` is for avatars and server icons, which turn
      // into circles with the "Round icons" setting; `leaf` has two larger and two smaller corners.
      borderRadius: {
        sm: '0.45rem',
        md: '0.6rem',
        lg: '0.75rem',
        xl: '1.05rem',
        '2xl': '1.35rem',
        '3xl': '1.65rem',
        '4xl': '1.95rem',
        icon: '32%',
        leaf: '1.8rem 0.75rem',
      },
    },
  },
} satisfies Config;
