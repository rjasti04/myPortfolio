/**
 * The site's built-in palette: what every visitor wears while no site default is saved, and
 * what the Theme tab's editor starts from then. It is `DEFAULT_COLORS` in
 * `frontend/js/theme-palette.js`, which `tests/unit/theme-domain.test.ts` holds it to. It is
 * data, not this app's styling, but it is colours, so it is written here (R24).
 */
export const BUILT_IN_COLOURS = {
  primary: "#D88D31",
  secondary: "#36C987",
  accent: "#9442D7",
} as const;
