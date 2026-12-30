import { useId } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Defs, Ellipse, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { palette, useTheme } from '../../lib/theme';

/** The artwork is shared by the signed-in Accounts and Overview welcome. */
export function WelcomeIllustration() {
  const { isDark } = useTheme();
  const { mint, ink } = palette;
  const finish = 'welcome-paper-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');

  return (
    <View aria-hidden accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      pointerEvents="none" className="relative h-[96px] w-[132px] shrink-0 overflow-hidden rounded-2xl border border-mint-200/70 bg-mint-100/60 dark:border-mint-800/70 dark:bg-mint-900/60">
      <View className="absolute inset-0">
        <Svg width="100%" height="100%" viewBox="48 28 304 276">
          <Defs>
            <LinearGradient id={finish} x1="0%" y1="0%" x2="100%" y2="100%">
              <Stop offset="0" stopColor={isDark ? mint[100] : ink[50]} />
              <Stop offset="1" stopColor={isDark ? mint[300] : mint[100]} />
            </LinearGradient>
          </Defs>

          <Circle cx={200} cy={166} r={118} fill={isDark ? mint[950] : mint[100]} />
          <Circle cx={200} cy={166} r={137} fill="none" stroke={isDark ? mint[700] : mint[200]} strokeWidth={1} />
          <Ellipse cx={206} cy={267} rx={125} ry={17} fill={isDark ? ink[950] : mint[600]} opacity={isDark ? 0.5 : 0.17} />

          <G rotation={-13} originX={180} originY={141}>
            <Rect x={83} y={90} width={181} height={117} rx={17} fill={mint[900]} />
            <Rect x={80} y={84} width={181} height={117} rx={17} fill={isDark ? mint[600] : mint[700]} stroke={isDark ? mint[500] : mint[800]} strokeWidth={1} />
            <Path d="M97 98H242" stroke={mint[200]} strokeOpacity={0.52} strokeWidth={1.5} strokeLinecap="round" />
            <Rect x={98} y={115} width={24} height={19} rx={5} fill={mint[300]} />
            <Path d="M99 124H121M110 116V133" stroke={mint[600]} strokeWidth={1} />
            <Path d="M99 171H157M99 180H127" fill="none" stroke={mint[200]} strokeWidth={3} strokeLinecap="round" />
          </G>

          <G rotation={9} originX={220} originY={182}>
            <Rect x={122} y={133} width={192} height={117} rx={17} fill={isDark ? mint[700] : mint[500]} />
            <Rect x={118} y={127} width={192} height={117} rx={17} fill={`url(#${finish})`} stroke={isDark ? mint[400] : mint[200]} strokeWidth={1} />
            <Path d="M135 137H292" stroke="#FFFFFF" strokeOpacity={0.7} strokeWidth={1.5} strokeLinecap="round" />
            <Rect x={138} y={151} width={41} height={7} rx={3.5} fill={mint[800]} />
            <Rect x={260} y={150} width={29} height={9} rx={4.5} fill={mint[400]} />
            <Path d="M138 175H290M138 205H290" fill="none" stroke={mint[600]} strokeOpacity={0.45} />
            <Circle cx={145} cy={190} r={5} fill={mint[600]} />
            <Circle cx={145} cy={221} r={5} fill={mint[500]} />
            <Path d="M158 190H199M158 221H190M261 190H287M261 221H282" fill="none" stroke={mint[700]} strokeWidth={3} strokeLinecap="round" />
          </G>

          <G rotation={-12} originX={292} originY={235}>
            <Circle cx={295} cy={240} r={31} fill={isDark ? mint[800] : mint[600]} />
            <Circle cx={292} cy={235} r={31} fill={isDark ? mint[300] : mint[200]} stroke={isDark ? mint[100] : mint[400]} strokeWidth={1} />
            <Circle cx={292} cy={235} r={25} fill="none" stroke={ink[50]} strokeOpacity={0.78} strokeWidth={1.5} />
            <Path d="M283 244C280 228 295 225 302 224C301 236 295 243 283 244ZM281 247L296 231"
              fill="none" stroke={mint[800]} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          </G>
        </Svg>
      </View>
    </View>
  );
}
