import type { Config } from 'tailwindcss';
import animate from 'tailwindcss-animate';

const config: Config = {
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
        // Dark-theme values (qoder.com palette). The light-theme names stay so components need no rewrite:
        // "50" shades are dark tints for backgrounds, "700"+ shades are light tones for text on them.
        canvas: '#1c1c1a',
        ink: { DEFAULT: '#eeeeeb', soft: '#c2c2bd', muted: '#959590' },
        line: '#2a2926',
        brand: {
          50: '#172a17',
          100: '#1f381f',
          200: '#264926',
          300: '#30582f',
          400: '#6ad86c',
          500: '#3d8c66',
          600: '#5fcd61',
          700: '#6ad86c',
          800: '#a0eb9d',
          900: '#bdf2bb',
        },
        red: { 50: '#2a1311', 100: '#341815', 200: '#4d2522', 300: '#7d3a33', 400: '#e5847b', 500: '#db655c', 600: '#e8776e', 700: '#ef9088', 800: '#f4aba4', 900: '#f8c8c3' },
        amber: { 50: '#271d0b', 100: '#33260e', 200: '#4d3a16', 300: '#8a6422', 400: '#efb041', 500: '#e5a237', 600: '#f0b756', 700: '#f3c46f', 800: '#f5cd84', 900: '#f8dca6', 950: '#1c1404' },
        sky: { 50: '#0f2029', 100: '#132a36', 200: '#1d3d4e', 500: '#5ab4dc', 700: '#86c9e8' },
        violet: { 50: '#1e1630', 200: '#382a5a', 500: '#9d7cf0', 700: '#b9a2f5' },
        slate: { 100: '#232320', 200: '#2f312d', 300: '#484843', 400: '#61615c', 600: '#b0b0aa' },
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
        card: '0 1px 2px rgba(0, 0, 0, 0.35)',
        pop: '0 16px 40px -12px rgba(0, 0, 0, 0.7), 0 2px 8px rgba(0, 0, 0, 0.4)',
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
