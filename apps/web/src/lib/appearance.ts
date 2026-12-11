export type Appearance = 'system' | 'daybreak' | 'dusk';
export type ResolvedAppearance = Exclude<Appearance, 'system'>;

export const APPEARANCE_KEY = 'aero.appearance';

export function isAppearance(value: unknown): value is Appearance {
  return value === 'system' || value === 'daybreak' || value === 'dusk';
}

/** Apply the stored preference before the first rendered frame. */
export const appearanceBootstrap = `
(() => {
  let preference = 'system';
  try {
    const stored = localStorage.getItem('${APPEARANCE_KEY}');
    if (['system', 'daybreak', 'dusk'].includes(stored)) preference = stored;
  } catch {}
  const root = document.documentElement;
  root.dataset.aeroPreference = preference;
  root.dataset.aeroTheme = preference === 'system'
    ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dusk' : 'daybreak')
    : preference;
})();
`;
