// Colours that change in dark mode read CSS variables (set in styles.css), so most components need no dark: classes.
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;
const scale = (hue, shades) => Object.fromEntries(shades.map((n) => [n, v(`${hue}-${n}`)]));
const greys = scale('stone', [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]);

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/dashboard/**/*.{ts,tsx,html}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', '"SF Pro Text"', '"Segoe UI"', 'system-ui', 'sans-serif'],
        display: ['ui-rounded', '"SF Pro Rounded"', '-apple-system', 'system-ui', 'sans-serif'],
      },
      colors: {
        // Cool greys, so every stone-* (and zinc-*) class follows the Deskworthy palette. They flip in dark mode.
        stone: { ...greys, 950: '#0b0d10' },
        zinc: { ...greys, 950: '#0b0d10' },
        /** The page background. */
        paper: v('paper'),
        /** Cards, buttons and inputs (white in light mode). */
        surface: v('surface'),
        ink: v('ink'),
        visitors: v('visitors'),
        visitorsSoft: v('visitors-soft'),
        revenue: '#f0a63a',
        revenueInk: v('revenue-ink'),
        revenueSoft: v('revenue-soft'),
        // Only the tints (backgrounds) and the dark text shades flip; the 500-600 accents read well on both.
        amber: scale('amber', [50, 100, 200, 700, 800, 900]),
        red: scale('red', [50, 100, 200, 700]),
        emerald: scale('emerald', [50, 100, 200, 800]),
        violet: scale('violet', [50, 200, 700]),
        indigo: scale('indigo', [50, 100]),
        sky: scale('sky', [50, 700]),
      },
      boxShadow: {
        card: '0 1px 2px rgba(18,21,25,0.04), 0 1px 1px rgba(18,21,25,0.02)',
        elevated: '0 4px 6px -1px rgba(18,21,25,0.05), 0 2px 4px -2px rgba(18,21,25,0.05)',
      },
    },
  },
  plugins: [],
};
