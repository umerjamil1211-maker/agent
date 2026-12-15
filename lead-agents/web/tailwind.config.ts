import type { Config } from 'tailwindcss';
import animate from 'tailwindcss-animate';

/** A palette colour from its CSS variable, keeping Tailwind opacity modifiers (bg-brand-50/60). */
const v = (name: string) => `rgb(var(--c-${name}) / <alpha-value>)`;
const scale = (name: string, steps: number[]) => Object.fromEntries(steps.map((n) => [n, v(`${name}-${n}`)]));

const config: Config = {
  darkMode: 'class',
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // shadcn/ui tokens (values in app/globals.css)
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        primary: { DEFAULT: 'hsl(var(--primary))', foreground: 'hsl(var(--primary-foreground))' },
        secondary: { DEFAULT: 'hsl(var(--secondary))', foreground: 'hsl(var(--secondary-foreground))' },
        destructive: { DEFAULT: 'hsl(var(--destructive))', foreground: 'hsl(var(--destructive-foreground))' },
        muted: { DEFAULT: 'hsl(var(--muted))', foreground: 'hsl(var(--muted-foreground))' },
        accent: { DEFAULT: 'hsl(var(--accent))', foreground: 'hsl(var(--accent-foreground))' },
        popover: { DEFAULT: 'hsl(var(--popover))', foreground: 'hsl(var(--popover-foreground))' },
        card: { DEFAULT: 'hsl(var(--card))', foreground: 'hsl(var(--card-foreground))' },
        sidebar: {
          DEFAULT: 'hsl(var(--sidebar))',
          foreground: 'hsl(var(--sidebar-foreground))',
          muted: 'hsl(var(--sidebar-muted))',
          accent: 'hsl(var(--sidebar-accent))',
          border: 'hsl(var(--sidebar-border))',
        },
        // The palette reads CSS variables (app/globals.css), so light and dark share every class name:
        // "50" shades are soft tints for backgrounds, "700"+ shades are text tones on them, in both themes.
        canvas: v('canvas'),
        ink: { DEFAULT: v('ink'), soft: v('ink-soft'), muted: v('ink-muted') },
        line: v('line'),
        brand: scale('brand', [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]),
        red: scale('red', [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]),
        amber: scale('amber', [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]),
        sky: scale('sky', [50, 100, 200, 500, 700]),
        violet: scale('violet', [50, 200, 500, 700]),
        slate: scale('slate', [100, 200, 300, 400, 600]),
        // Agent identity tones (lib/format.ts)
        azure: scale('azure', [50, 200, 500, 700]),
        teal: scale('teal', [50, 200, 500, 700]),
        coral: scale('coral', [50, 200, 500, 700]),
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', '-apple-system', '"Segoe UI"', 'Roboto', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: 'var(--shadow-card)',
        pop: 'var(--shadow-pop)',
      },
      keyframes: {
        caret: { '0%, 49%': { opacity: '1' }, '50%, 100%': { opacity: '0' } },
        ping: { '75%, 100%': { transform: 'scale(2.2)', opacity: '0' } },
        slidein: { from: { transform: 'translateX(24px)', opacity: '0' }, to: { transform: 'translateX(0)', opacity: '1' } },
        fadein: { from: { opacity: '0', transform: 'translateY(-3px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        flow: { '0%': { left: '0%', opacity: '0' }, '20%': { opacity: '1' }, '80%': { opacity: '1' }, '100%': { left: 'calc(100% - 6px)', opacity: '0' } },
      },
      animation: {
        caret: 'caret 1s steps(1) infinite',
        ping: 'ping 1.6s cubic-bezier(0, 0, 0.2, 1) infinite',
        slidein: 'slidein 180ms ease-out',
        fadein: 'fadein 220ms ease-out',
        flow: 'flow 1.3s cubic-bezier(0.4, 0, 0.2, 1) infinite',
      },
    },
  },
  plugins: [animate],
};

export default config;
