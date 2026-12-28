export type ThemeMode = 'system' | 'light' | 'dark'
const KEY = 'q2a_theme'

function resolve(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'system') return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  return mode
}

export function currentThemeMode(): ThemeMode {
  const saved = localStorage.getItem(KEY)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

export function applyTheme(mode: ThemeMode): void {
  const theme = resolve(mode)
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
}

export function setThemeMode(mode: ThemeMode): void {
  if (mode === 'system') localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, mode)
  applyTheme(mode)
}

export function initTheme(): void {
  applyTheme(currentThemeMode())
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (currentThemeMode() === 'system') applyTheme('system')
  })
}
