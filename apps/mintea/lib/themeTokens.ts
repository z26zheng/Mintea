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
    50: '#EDFBF5',
    100: '#D3F5E6',
    200: '#A8EACE',
    300: '#72D9B0',
    400: '#3FC291',
    500: '#1FA678',
    600: '#138661',
    700: '#106B4F',
    800: '#0E5540',
    900: '#0C4635',
    950: '#04281E',
  },
  ink: {
    50: '#F7F9F7',
    100: '#EFF3F0',
    200: '#E2E8E4',
    300: '#CDD7D1',
    400: '#A4ADB8',
    500: '#74808E',
    600: '#54606E',
    700: '#3C4753',
    800: '#28313B',
    900: '#1A212A',
    950: '#0E1513',
  },
  positive: {
    50: '#ECFDF3',
    100: '#D1FAE5',
    200: '#A7F3D0',
    300: '#6EE7B7',
    400: '#34D399',
    500: '#10B981',
    600: '#059669',
    700: '#047857',
    800: '#065F46',
    900: '#064E3B',
    950: '#022C22',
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
  heroBackground: '#06110E',
  heroBackgroundSoft: '#0D3226',
  heroBackgroundDeep: '#050D0A',
  heroOverlay: '#03100C',
  heroText: '#F7FFF9',
  heroTextMuted: '#E7F6EF',
  heroTextFaint: '#B9D1C5',
  heroTextBright: '#7DFFC4',
  accent: '#4BE0A7',
  accentBright: '#7DFFC4',
  accentDeep: '#0D7654',
  lavender: '#9B91FF',
  featureBackground: '#0E1D17',
  featureBackgroundAlt: '#15251F',
  featureText: '#F1FFF7',
  featureTextMuted: '#D3F7E6',
  featureCard: '#131B18',
  featureCardMint: '#17392E',
  featureCardLavender: '#15132A',
  featureCardTea: '#2B2118',
  featurePanel: '#0B1713',
  featurePanelText: '#F5FFF8',
  featurePanelMuted: '#D1ECDF',
  securityBackground: '#1D3027',
  securityText: '#F1FFF7',
  securityTextMuted: '#DEF2E8',
  finalBackground: '#0D7654',
  finalText: '#EFFFF7',
  finalTextMuted: '#E2FAEF',
  finalButtonBackground: '#05150F',
  finalButtonText: '#EFFFF7',
  footerBackground: '#050D0A',
  footerText: '#E3F6EC',
  cream: '#F2F0E9',
  tea: '#D9B477',
  teaDark: '#351003',
  teaLight: '#F5DDB8',
  gold: '#D6AB66',
  porcelain: '#F1EBDD',
  porcelainShadow: '#0A2E24',
  white: '#FFFFFF',
  black: '#000000',
  three: {
    leafTop: '#4BC88F',
    leafTopEmissive: '#08714D',
    leafTopSheen: '#82E8BB',
    leafUnderside: '#31996A',
    leafUndersideEmissive: '#07553A',
    leafUndersideSheen: '#63C99B',
    leafVein: '#B0F7D4',
    leafVeinEmissive: '#238961',
    leafDew: '#D8FFF0',
    leafDewEmissive: '#0A422F',
    leafStem: '#39B77F',
    leafStemEmissive: '#052D20',
    leafEdge: '#208C62',
    leafEdgeEmissive: '#063A29',
    ring: '#BDF8DC',
    ringEmissive: '#0B4F39',
    card: '#9BCFBA',
    cardEmissive: '#0B3929',
    mintCard: '#1CA878',
    mintCardEmissive: '#0B5B42',
    particle: '#B6FFE1',
    ambientLight: '#EFFFF7',
    hemisphereGround: '#0A2E24',
    keyLight: '#FFF1D5',
    mintLight: '#2FE3A6',
    lavenderLight: '#9B91FF',
    amberLight: '#FFB76E',
  },
};

const lightLanding: LandingColors = {
  heroBackground: '#F2F8F4',
  heroBackgroundSoft: '#DFF4E9',
  heroBackgroundDeep: '#E7F1EB',
  heroOverlay: '#D7E8DE',
  heroText: '#10211B',
  heroTextMuted: '#385449',
  heroTextFaint: '#60786D',
  heroTextBright: '#0D7654',
  accent: '#138661',
  accentBright: '#0D7654',
  accentDeep: '#0C4635',
  lavender: '#6F65BD',
  featureBackground: '#F2F0E9',
  featureBackgroundAlt: '#E8D5B7',
  featureText: '#10211B',
  featureTextMuted: '#153027',
  featureCard: '#E7E9E1',
  featureCardMint: '#C5F2DF',
  featureCardLavender: '#D7D2F3',
  featureCardTea: '#E3D9C7',
  featurePanel: '#0B1713',
  featurePanelText: '#F5FFF8',
  featurePanelMuted: '#D1ECDF',
  securityBackground: '#1D3027',
  securityText: '#F1FFF7',
  securityTextMuted: '#DEF2E8',
  finalBackground: '#4BE0A7',
  finalText: '#09261C',
  finalTextMuted: '#07271C',
  finalButtonBackground: '#09261C',
  finalButtonText: '#FFFFFF',
  footerBackground: '#050D0A',
  footerText: '#E3F6EC',
  cream: '#F2F0E9',
  tea: '#D9B477',
  teaDark: '#351003',
  teaLight: '#F5DDB8',
  gold: '#B79A63',
  porcelain: '#F1EBDD',
  porcelainShadow: '#042319',
  white: '#FFFFFF',
  black: '#000000',
  three: {
    leafTop: '#39B77F',
    leafTopEmissive: '#07553A',
    leafTopSheen: '#82E8BB',
    leafUnderside: '#208C62',
    leafUndersideEmissive: '#063A29',
    leafUndersideSheen: '#63C99B',
    leafVein: '#8BE7BF',
    leafVeinEmissive: '#1B8F64',
    leafDew: '#D8FFF0',
    leafDewEmissive: '#0A422F',
    leafStem: '#31996A',
    leafStemEmissive: '#052D20',
    leafEdge: '#1B8F64',
    leafEdgeEmissive: '#063A29',
    ring: '#72D9B0',
    ringEmissive: '#106B4F',
    card: '#6AA98C',
    cardEmissive: '#0B3929',
    mintCard: '#138661',
    mintCardEmissive: '#0B5B42',
    particle: '#3FC291',
    ambientLight: '#F5FFF8',
    hemisphereGround: '#D3E9DD',
    keyLight: '#FFF6E9',
    mintLight: '#1FA678',
    lavenderLight: '#6F65BD',
    amberLight: '#C78645',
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
    brandStart: isDark ? '#72F0BD' : '#2CC596',
    brandDeep: isDark ? '#0B6A4E' : '#0C5A46',
    brandHighlight: isDark ? '#C6FFE8' : '#BFF6E3',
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
