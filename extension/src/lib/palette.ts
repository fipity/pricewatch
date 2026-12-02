/**
 * Store colours: a validated colourblind-safe categorical palette, assigned in a
 * fixed order (never cycled by rank), with separate steps for light and dark
 * surfaces. Every second store also gets a dash pattern, so lines can be told
 * apart without colour.
 */
export const SERIES_LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const SERIES_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
export const DASHES: number[][] = [[], [7, 4], [2, 3], [10, 3, 2, 3]];

export const isDark = () => matchMedia('(prefers-color-scheme: dark)').matches;

export function seriesStyle(index: number, dark = isDark()) {
  const colours = dark ? SERIES_DARK : SERIES_LIGHT;
  return { colour: colours[index % colours.length]!, dash: DASHES[index % DASHES.length]! };
}
