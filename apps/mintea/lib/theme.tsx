import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Appearance, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { colorScheme, useColorScheme } from "nativewind";

import {
  isThemePreference,
  resolveThemePreference,
  type ThemePreference,
} from "./themePreference";

import palette from "./palette.json";
export { palette };

export type ThemeColors = {
  background: string;
  surface: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  accentSoft: string;
  onPrimary: string;
  positive: string;
  negative: string;
  grid: string;
};

const light: ThemeColors = {
  background: palette.ink[50],
  surface: palette.white,
  border: palette.ink[200],
  text: palette.ink[900],
  textMuted: palette.ink[500],
  accent: palette.mint[600],
  accentSoft: palette.mint[100],
  onPrimary: palette.white,
  positive: palette.positive,
  negative: palette.negative,
  grid: palette.ink[200],
};

const dark: ThemeColors = {
  background: palette.ink[950],
  surface: palette.ink[900],
  border: palette.ink[800],
  text: palette.ink[50],
  textMuted: palette.ink[400],
  accent: palette.mint[400],
  accentSoft: palette.mint[900],
  onPrimary: palette.mint[950],
  positive: "#A1DB86",
  negative: "#F87171",
  grid: palette.ink[800],
};

const THEME_STORAGE_KEY = "mintea.theme-preference";
const web = Platform.OS === "web";
const useAppearanceEffect = web ? useLayoutEffect : useEffect;

function readWebPreference(storage?: Storage): ThemePreference {
  const stored = storage?.getItem(THEME_STORAGE_KEY);
  return isThemePreference(stored) ? stored : "system";
}

function initialPreference(): ThemePreference {
  if (web) {
    // Match the HTML startup surface before the first React frame.
    try {
      return readWebPreference(globalThis.window?.localStorage);
    } catch { /* Use the system theme when storage is blocked. */ }
  }
  return "system";
}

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
  const [preference, setPreferenceState] = useState<ThemePreference>(initialPreference);
  const [isReady, setIsReady] = useState(web);
  const changedBeforeLoad = useRef(false);

  useEffect(() => {
    if (web) return;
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

  useAppearanceEffect(() => {
    if (!web || !globalThis.window) return;
    const browser = globalThis.window;

    function syncPreference(event?: StorageEvent) {
      if (event && event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      try {
        const storage = browser.localStorage;
        if (event && event.storageArea !== storage) return;
        // A queued event may describe an older write. Read the current value.
        setPreferenceState(readWebPreference(storage));
      } catch { /* Keep the current theme when storage is blocked. */ }
    }

    browser.addEventListener("storage", syncPreference);
    syncPreference();
    return () => browser.removeEventListener("storage", syncPreference);
  }, []);

  useAppearanceEffect(() => {
    // NativeWind releases the native override for "system" and follows
    // appearance changes on resume. A resolved color would pin the window.
    if (!web) {
      colorScheme.set(preference);
      return;
    }

    // The web class must still reflect the resolved system preference.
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

  const setPreference = useCallback(
    async (next: ThemePreference) => {
      if (web) {
        // The browser only notifies other documents. Update this one after the write.
        globalThis.window.localStorage.setItem(THEME_STORAGE_KEY, next);
        setPreferenceState(next);
        return;
      }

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
      {children}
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
    colors: isDark ? dark : light,
    isDark,
    ...context,
  };
}
