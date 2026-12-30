/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './app/**/*.{js,jsx,ts,tsx}',
    './components/**/*.{js,jsx,ts,tsx}',
    './lib/**/*.{js,jsx,ts,tsx}',
  ],
  presets: [require('nativewind/preset')],
  // 'class' rather than 'media': NativeWind's runtime refuses to set a colour
  // scheme under 'media', and following the OS still needs an explicit
  // `setColorScheme('system')` call — see app/_layout.tsx. It also leaves room
  // for a manual in-app theme toggle later.
  darkMode: 'class',
  theme: {
    extend: {
      colors: require('./lib/palette.json'),
      fontFamily: {
        display: ['Manrope-SemiBold'],
        editorial: ['InstrumentSerif-Italic'],
      },
      fontVariant: {
        tabular: ['tabular-nums'],
      },
    },
  },
  plugins: [
    require('tailwindcss/plugin')(({ addVariant }) => {
      // NativeWind 4 drops the :focus-visible condition on native, leaving
      // the ring's box shadow on every button. Keep web's input-modality
      // detection and use the supported native focus event on phones.
      if (process.env.NATIVEWIND_OS && process.env.NATIVEWIND_OS !== 'web') {
        addVariant('focus-visible', '&:focus');
      }
    }),
  ],
};
