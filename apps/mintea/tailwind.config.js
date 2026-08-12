/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './app/**/*.{js,jsx,ts,tsx}',
    './components/**/*.{js,jsx,ts,tsx}',
  ],
  presets: [require('nativewind/preset')],
  // 'class' rather than 'media': NativeWind's runtime refuses to set a colour
  // scheme under 'media', and following the OS still needs an explicit
  // `setColorScheme('system')` call — see app/_layout.tsx. It also leaves room
  // for a manual in-app theme toggle later.
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Every color is an inherited RGB variable from lib/themeTokens.ts.
        // Keeping the existing palette names means the UI can migrate
        // incrementally without leaving a second light/dark palette in the
        // Tailwind config.
        mint: colorScale('mint'),
        ink: colorScale('ink'),
        positive: cssColor('positive'),
        negative: cssColor('negative'),
        red: colorScale('negative'),
        amber: colorScale('warning'),
        emerald: colorScale('positive'),
        green: colorScale('positive'),
        white: cssColor('white'),
        black: cssColor('black'),

        // Semantic names for new components. Existing palette classes above
        // remain valid while new work can communicate intent directly.
        background: cssColor('background'),
        surface: cssColor('surface'),
        'surface-muted': cssColor('surface-muted'),
        'surface-raised': cssColor('surface-raised'),
        border: cssColor('border'),
        'border-strong': cssColor('border-strong'),
        text: cssColor('text'),
        'text-strong': cssColor('text-strong'),
        'text-subtle': cssColor('text-subtle'),
        'text-muted': cssColor('text-muted'),
        'text-faint': cssColor('text-faint'),
        accent: cssColor('accent'),
        'accent-strong': cssColor('accent-strong'),
        'accent-soft': cssColor('accent-soft'),
        'accent-faint': cssColor('accent-faint'),
        'on-accent': cssColor('on-accent'),
        warning: cssColor('warning'),
        'warning-soft': cssColor('warning-soft'),
        'warning-text': cssColor('warning-text'),
      },
      fontVariant: {
        tabular: ['tabular-nums'],
      },
    },
  },
  plugins: [],
};

function cssColor(name) {
  return `rgb(var(--theme-${name}) / <alpha-value>)`;
}

function colorScale(name) {
  return Object.fromEntries(
    [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map((step) => [
      step,
      cssColor(`${name}-${step}`),
    ]),
  );
}
