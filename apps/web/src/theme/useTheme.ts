import { useCallback, useEffect, useState } from 'react';

export type Theme = 'dark' | 'light';

/** Also read by the inline script in index.html, so the theme applies before first paint. */
export const THEME_STORAGE_KEY = 'acr-theme';

function storedTheme(): Theme {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

/** Dark by default; the user's choice is remembered in this browser only. */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(storedTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Remembering the theme is a convenience; the app works without storage.
    }
  }, [theme]);

  const toggle = useCallback(() => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  }, []);

  return { theme, toggle };
}
