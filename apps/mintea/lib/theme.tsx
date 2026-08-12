import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Appearance, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { colorScheme, useColorScheme, vars } from "nativewind";

import {
  isThemePreference,
  resolveThemePreference,
  type ThemePreference,
} from "./themePreference";
import {
  dark,
  light,
  themeVariables,
  type ThemeColors,
} from "./themeTokens";

export { palette } from "./themeTokens";
export type { ThemeColors } from "./themeTokens";

const THEME_STORAGE_KEY = "mintea.theme-preference";

type ThemeContextValue = {
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => Promise<void>;
  isReady: boolean;
};

const ThemeContext = createContext<ThemeContextValue>({
  preference: "system",
  setPreference: async () => undefined,
  isReady: false,
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>("system");
  const [isReady, setIsReady] = useState(false);
  const changedBeforeLoad = useRef(false);
  const { colorScheme: scheme } = useColorScheme();
  const activeTheme = scheme === "dark" ? dark : light;
  const variables = useMemo(
    () => themeVariables(activeTheme),
    [activeTheme],
  );

  useEffect(() => {
    let active = true;

    void AsyncStorage.getItem(THEME_STORAGE_KEY)
      .then((stored) => {
        if (active && !changedBeforeLoad.current && isThemePreference(stored)) {
          setPreferenceState(stored);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setIsReady(true);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const apply = () => {
      colorScheme.set(
        resolveThemePreference(preference, Appearance.getColorScheme()),
      );
    };

    apply();

    if (preference !== "system") return;
    const subscription = Appearance.addChangeListener(apply);
    return () => subscription.remove();
  }, [preference]);

  // The NativeWind variables are inherited by every native/web component.
  // Mirror them onto the document root as well so body-level CSS (including
  // the public landing page) follows the same preference before app content
  // mounts and outside the provider's wrapper element.
  useEffect(() => {
    if (typeof document === "undefined") return;

    const root = document.documentElement;
    Object.entries(variables).forEach(([name, value]) => {
      root.style.setProperty(name, value);
    });
    root.dataset.theme = scheme === "dark" ? "dark" : "light";
    root.style.colorScheme = scheme === "dark" ? "dark" : "light";
  }, [scheme, variables]);

  const setPreference = useCallback(
    async (next: ThemePreference) => {
      if (next === preference) return;

      changedBeforeLoad.current = true;
      setPreferenceState(next);

      try {
        await AsyncStorage.setItem(THEME_STORAGE_KEY, next);
      } catch (error) {
        setPreferenceState(preference);
        throw error;
      }
    },
    [preference],
  );

  return (
    <ThemeContext.Provider value={{ preference, setPreference, isReady }}>
      <View style={[{ flex: 1 }, vars(variables)]}>{children}</View>
    </ThemeContext.Provider>
  );
}

export function useTheme(): {
  colors: ThemeColors;
  isDark: boolean;
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => Promise<void>;
  isReady: boolean;
} {
  const { colorScheme: scheme } = useColorScheme();
  const context = useContext(ThemeContext);
  const isDark = scheme === "dark";

  return {
    colors: (isDark ? dark : light).colors,
    isDark,
    ...context,
  };
}
