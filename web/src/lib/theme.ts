/**
 * Light or dark: the person's own choice, kept in this browser, or the system's setting. index.html
 * applies it before the first paint; this keeps it in step afterwards.
 */
export type ThemeChoice = 'system' | 'light' | 'dark';

const KEY = 'ducat.theme';
/** The browser bar's colour in each theme: the page background. */
const BAR = { light: '#f5f4f1', dark: '#1e1e1b' };
const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)');

export function readTheme(): ThemeChoice {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return 'system';
  }
}

function apply(choice: ThemeChoice) {
  const theme = choice === 'system' ? (systemDark().matches ? 'dark' : 'light') : choice;
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute('content', BAR[theme]));
}

export function setTheme(choice: ThemeChoice) {
  try {
    if (choice === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // private windows can refuse storage: the choice then lasts as long as the page
  }
  apply(choice);
  window.dispatchEvent(new Event('ducat-theme'));
}

/** Follow the system while that is the choice, and another tab's choice when it changes. */
export function watchTheme() {
  apply(readTheme());
  systemDark().addEventListener('change', () => {
    if (readTheme() === 'system') apply('system');
  });
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      apply(readTheme());
      window.dispatchEvent(new Event('ducat-theme'));
    }
  });
}
