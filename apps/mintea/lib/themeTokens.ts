/**
 * The color source of truth for the app.
 *
 * React Native styles need concrete color strings, while NativeWind and the
 * web landing page need values that can change without rewriting every
 * component. `themeVariables` exposes the same tokens as RGB channels so
 * Tailwind opacity modifiers (`bg-ink-50/80`, for example) keep working on
 * every platform.
 */

export const palette = {
  mint: {
    50: '#F2FBEF',
    100: '#E0F7DE',
    200: '#BBEFC0',
    300: '#86E6A0',
    400: '#48D77E',
    500: '#19B965',
    600: '#0B8750',
    700: '#076B3D',
    800: '#055633',
    900: '#043F27',
    950: '#022719',
  },
  ink: {
    50: '#F7FAF7',
    100: '#EEF4EE',
    200: '#DEE8DF',
    300: '#C7D4C9',
    400: '#9AAC9C',
    500: '#6F8172',
    600: '#526456',
    700: '#3A4A3D',
    800: '#263429',
    900: '#17231A',
    950: '#0A110D',
  },
  positive: {
    50: '#EDFFF2',
    100: '#D6FBDD',
    200: '#AFF3BB',
    300: '#75EA92',
    400: '#35D973',
    500: '#13BC59',
    600: '#0A9746',
    700: '#07763A',
    800: '#065F30',
    900: '#054B27',
    950: '#032B18',
  },
  negative: {
    50: '#FEF2F2',
    100: '#FEE2E2',
    200: '#FECACA',
    300: '#FCA5A5',
    400: '#F87171',
    500: '#EF4444',
    600: '#DC2626',
    700: '#B91C1C',
    800: '#991B1B',
    900: '#7F1D1D',
    950: '#450A0A',
  },
  warning: {
    50: '#FFFBEB',
    100: '#FEF3C7',
    200: '#FDE68A',
    300: '#FCD34D',
    400: '#FBBF24',
    500: '#F59E0B',
    600: '#D97706',
    700: '#B45309',
    800: '#92400E',
    900: '#78350F',
    950: '#451A03',
  },
  white: '#FFFFFF',
  black: '#000000',
} as const;

export type LandingColors = {
  heroBackground: string;
  heroBackgroundSoft: string;
  heroBackgroundDeep: string;
  heroOverlay: string;
  heroText: string;
  heroTextMuted: string;
  heroTextFaint: string;
  heroTextBright: string;
  accent: string;
  accentBright: string;
  accentDeep: string;
  lavender: string;
  featureBackground: string;
  featureBackgroundAlt: string;
  featureText: string;
  featureTextMuted: string;
  featureCard: string;
  featureCardMint: string;
  featureCardLavender: string;
  featureCardTea: string;
  featurePanel: string;
  featurePanelText: string;
  featurePanelMuted: string;
  securityBackground: string;
  securityText: string;
  securityTextMuted: string;
  finalBackground: string;
  finalText: string;
  finalTextMuted: string;
  finalButtonBackground: string;
  finalButtonText: string;
  footerBackground: string;
  footerText: string;
  cream: string;
  tea: string;
  teaDark: string;
  teaLight: string;
  gold: string;
  porcelain: string;
  porcelainShadow: string;
  white: string;
  black: string;
  three: {
    leafTop: string;
    leafTopEmissive: string;
    leafTopSheen: string;
    leafUnderside: string;
    leafUndersideEmissive: string;
    leafUndersideSheen: string;
    leafVein: string;
    leafVeinEmissive: string;
    leafDew: string;
    leafDewEmissive: string;
    leafStem: string;
    leafStemEmissive: string;
    leafEdge: string;
    leafEdgeEmissive: string;
    ring: string;
    ringEmissive: string;
    card: string;
    cardEmissive: string;
    mintCard: string;
    mintCardEmissive: string;
    particle: string;
    ambientLight: string;
    hemisphereGround: string;
    keyLight: string;
    mintLight: string;
    lavenderLight: string;
    amberLight: string;
  };
};

export type ThemeColors = {
  background: string;
  surface: string;
  surfaceMuted: string;
  surfaceRaised: string;
  border: string;
  borderStrong: string;
  text: string;
  textStrong: string;
  textSubtle: string;
  textMuted: string;
  textFaint: string;
  accent: string;
  accentStrong: string;
  accentSoft: string;
  accentFaint: string;
  onAccent: string;
  positive: string;
  positiveSoft: string;
  negative: string;
  negativeSoft: string;
  warning: string;
  warningSoft: string;
  warningText: string;
  grid: string;
  scrim: string;
  brandStart: string;
  brandDeep: string;
  brandHighlight: string;
  landing: LandingColors;
};

type ThemeScales = {
  mint: typeof palette.mint;
  ink: typeof palette.ink;
  positive: typeof palette.positive;
  negative: typeof palette.negative;
  warning: typeof palette.warning;
  white: string;
  black: string;
};

export type ThemeDefinition = {
  colors: ThemeColors;
  scales: ThemeScales;
};

const darkLanding: LandingColors = {
  heroBackground: '#050907',
  heroBackgroundSoft: '#123A23',
  heroBackgroundDeep: '#020403',
  heroOverlay: '#020604',
  heroText: '#F7FFF6',
  heroTextMuted: '#D4E7D4',
  heroTextFaint: '#9AAF9C',
  heroTextBright: '#C4F66A',
  accent: '#38E38A',
  accentBright: '#C4F66A',
  accentDeep: '#0A7B45',
  lavender: '#A89BFF',
  featureBackground: '#0B1510',
  featureBackgroundAlt: '#15261A',
  featureText: '#F5FFF4',
  featureTextMuted: '#CDE5CC',
  featureCard: '#14231A',
  featureCardMint: '#1D4D2B',
  featureCardLavender: '#242043',
  featureCardTea: '#3B2A18',
  featurePanel: '#061009',
  featurePanelText: '#F6FFF2',
  featurePanelMuted: '#C4DFC5',
  securityBackground: '#1A4028',
  securityText: '#F4FFF2',
  securityTextMuted: '#D8EDD4',
  finalBackground: '#B7F15B',
  finalText: '#09130A',
  finalTextMuted: '#10240D',
  finalButtonBackground: '#09130A',
  finalButtonText: '#F7FFF1',
  footerBackground: '#020403',
  footerText: '#D9EDDA',
  cream: '#F5F0E6',
  tea: '#E1B46A',
  teaDark: '#3B1B06',
  teaLight: '#FFE1A9',
  gold: '#E3B54F',
  porcelain: '#F8F1DE',
  porcelainShadow: '#082A17',
  white: '#FFFFFF',
  black: '#000000',
  three: {
    leafTop: '#00D633',
    leafTopEmissive: '#00D633',
    leafTopSheen: '#66FF78',
    leafUnderside: '#00A82A',
    leafUndersideEmissive: '#00A82A',
    leafUndersideSheen: '#39E65B',
    leafVein: '#D9FFD8',
    leafVeinEmissive: '#35D65A',
    leafDew: '#F2FFE3',
    leafDewEmissive: '#1A6B35',
    leafStem: '#00B82C',
    leafStemEmissive: '#007A1D',
    leafEdge: '#006A1A',
    leafEdgeEmissive: '#003E0F',
    ring: '#CBFF8E',
    ringEmissive: '#0A6D3A',
    card: '#2C6540',
    cardEmissive: '#0C3A1E',
    mintCard: '#23C873',
    mintCardEmissive: '#0A6540',
    particle: '#C9FF78',
    ambientLight: '#F0FFE8',
    hemisphereGround: '#123821',
    keyLight: '#FFF4D8',
    mintLight: '#00D633',
    lavenderLight: '#A99AFF',
    amberLight: '#FFC26A',
  },
};

const lightLanding: LandingColors = {
  heroBackground: '#F4F8F0',
  heroBackgroundSoft: '#E2F3D7',
  heroBackgroundDeep: '#D8EBDD',
  heroOverlay: '#D1E3D0',
  heroText: '#0C1710',
  heroTextMuted: '#324B38',
  heroTextFaint: '#67806B',
  heroTextBright: '#3F7D1B',
  accent: '#0B8750',
  accentBright: '#5B8E21',
  accentDeep: '#064929',
  lavender: '#6F5CCB',
  featureBackground: '#F7F2E8',
  featureBackgroundAlt: '#DBEDD1',
  featureText: '#0C1710',
  featureTextMuted: '#173522',
  featureCard: '#EEF1E8',
  featureCardMint: '#B9EB95',
  featureCardLavender: '#DED8FA',
  featureCardTea: '#F0D4AD',
  featurePanel: '#07110B',
  featurePanelText: '#F7FFF1',
  featurePanelMuted: '#CAE3C9',
  securityBackground: '#123A25',
  securityText: '#F5FFF2',
  securityTextMuted: '#D6E9D3',
  finalBackground: '#B7F15B',
  finalText: '#09130A',
  finalTextMuted: '#10240D',
  finalButtonBackground: '#09130A',
  finalButtonText: '#FFFFFF',
  footerBackground: '#020403',
  footerText: '#D9EDDA',
  cream: '#F7F2E8',
  tea: '#DCAA68',
  teaDark: '#3B1B06',
  teaLight: '#FFE1A9',
  gold: '#B27C2B',
  porcelain: '#F6EEDB',
  porcelainShadow: '#052D19',
  white: '#FFFFFF',
  black: '#000000',
  three: {
    leafTop: '#00D633',
    leafTopEmissive: '#00D633',
    leafTopSheen: '#66FF78',
    leafUnderside: '#00A82A',
    leafUndersideEmissive: '#00A82A',
    leafUndersideSheen: '#39E65B',
    leafVein: '#D9FFD8',
    leafVeinEmissive: '#35D65A',
    leafDew: '#F2FFE4',
    leafDewEmissive: '#14652F',
    leafStem: '#00B82C',
    leafStemEmissive: '#007A1D',
    leafEdge: '#006A1A',
    leafEdgeEmissive: '#003E0F',
    ring: '#86C95A',
    ringEmissive: '#247242',
    card: '#6DA25E',
    cardEmissive: '#0B3A1E',
    mintCard: '#10A05A',
    mintCardEmissive: '#075F39',
    particle: '#5DAF35',
    ambientLight: '#F7FFF1',
    hemisphereGround: '#C4DCC2',
    keyLight: '#FFF4E5',
    mintLight: '#00D633',
    lavenderLight: '#735ED4',
    amberLight: '#BE7D31',
  },
};

const scales: ThemeScales = {
  mint: palette.mint,
  ink: palette.ink,
  positive: palette.positive,
  negative: palette.negative,
  warning: palette.warning,
  white: palette.white,
  black: palette.black,
};

function colorsFor(
  mode: 'light' | 'dark',
  landing: LandingColors,
): ThemeColors {
  const isDark = mode === 'dark';
  return {
    background: isDark ? palette.ink[950] : palette.ink[50],
    surface: isDark ? palette.ink[900] : palette.white,
    surfaceMuted: isDark ? palette.ink[800] : palette.ink[100],
    surfaceRaised: isDark ? palette.ink[800] : palette.white,
    border: isDark ? palette.ink[800] : palette.ink[200],
    borderStrong: isDark ? palette.ink[700] : palette.ink[300],
    text: isDark ? palette.ink[50] : palette.ink[900],
    textStrong: isDark ? palette.white : palette.ink[950],
    textSubtle: isDark ? palette.ink[300] : palette.ink[700],
    textMuted: isDark ? palette.ink[400] : palette.ink[500],
    textFaint: isDark ? palette.ink[500] : palette.ink[400],
    accent: isDark ? palette.mint[400] : palette.mint[600],
    accentStrong: isDark ? palette.mint[300] : palette.mint[700],
    accentSoft: isDark ? palette.mint[900] : palette.mint[100],
    accentFaint: isDark ? palette.mint[950] : palette.mint[50],
    onAccent: palette.white,
    positive: isDark ? palette.positive[400] : palette.positive[600],
    positiveSoft: isDark ? palette.positive[900] : palette.positive[100],
    negative: isDark ? palette.negative[400] : palette.negative[600],
    negativeSoft: isDark ? palette.negative[950] : palette.negative[100],
    warning: isDark ? palette.warning[400] : palette.warning[600],
    warningSoft: isDark ? palette.warning[950] : palette.warning[100],
    warningText: isDark ? palette.warning[300] : palette.warning[800],
    grid: isDark ? palette.ink[800] : palette.ink[200],
    scrim: palette.black,
    brandStart: isDark ? '#6AF291' : '#2DCB70',
    brandDeep: isDark ? '#0A7341' : '#075A35',
    brandHighlight: isDark ? '#D4FF9A' : '#B8F57B',
    landing,
  };
}

export const light: ThemeDefinition = {
  colors: colorsFor('light', lightLanding),
  scales,
};

export const dark: ThemeDefinition = {
  colors: colorsFor('dark', darkLanding),
  scales,
};

function toRgbChannels(hex: string): string {
  const normalized = hex.replace(/^#/, '');
  const expanded = normalized.length === 3
    ? normalized.split('').map((channel) => `${channel}${channel}`).join('')
    : normalized;
  const value = Number.parseInt(expanded, 16);
  return `${(value >> 16) & 255} ${(value >> 8) & 255} ${value & 255}`;
}

/** Convert a theme hex token to the numeric form Three.js material APIs use. */
export function colorToThree(hex: string): number {
  return Number.parseInt(hex.replace(/^#/, ''), 16);
}

export function colorWithAlpha(hex: string, alpha: number): string {
  const value = colorToThree(hex);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

function cssVariableName(prefix: string, name: string): string {
  return `--theme-${prefix}-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

/** Values inherited by NativeWind, global CSS, and the web landing page. */
export function themeVariables(
  definition: ThemeDefinition,
): Record<string, string> {
  const variables: Record<string, string> = {};
  const addScale = (name: string, scale: Record<number, string>) => {
    Object.entries(scale).forEach(([step, value]) => {
      variables[cssVariableName(name, step)] = toRgbChannels(value);
    });
  };

  addScale('mint', definition.scales.mint);
  addScale('ink', definition.scales.ink);
  addScale('positive', definition.scales.positive);
  addScale('negative', definition.scales.negative);
  addScale('warning', definition.scales.warning);
  variables['--theme-white'] = toRgbChannels(definition.scales.white);
  variables['--theme-black'] = toRgbChannels(definition.scales.black);

  const semanticNames: Array<keyof Omit<ThemeColors, 'landing'>> = [
    'background',
    'surface',
    'surfaceMuted',
    'surfaceRaised',
    'border',
    'borderStrong',
    'text',
    'textStrong',
    'textSubtle',
    'textMuted',
    'textFaint',
    'accent',
    'accentStrong',
    'accentSoft',
    'accentFaint',
    'onAccent',
    'positive',
    'positiveSoft',
    'negative',
    'negativeSoft',
    'warning',
    'warningSoft',
    'warningText',
    'grid',
    'scrim',
    'brandStart',
    'brandDeep',
    'brandHighlight',
  ];
  semanticNames.forEach((name) => {
    variables[cssVariableName('', name).replace('--theme--', '--theme-')] =
      toRgbChannels(definition.colors[name]);
  });

  (Object.keys(definition.colors.landing).filter((name) => name !== 'three') as Array<
    keyof Omit<LandingColors, 'three'>
  >).forEach((name) => {
    variables[cssVariableName('landing', name)] = toRgbChannels(
      definition.colors.landing[name],
    );
  });
  Object.entries(definition.colors.landing.three).forEach(([name, value]) => {
    variables[cssVariableName('landing-three', name)] = toRgbChannels(value);
  });

  return variables;
}
