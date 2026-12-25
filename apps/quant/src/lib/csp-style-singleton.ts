/**
 * CSP-safe replacement for `react-style-singleton` (used by Radix's
 * `react-remove-scroll` / `react-remove-scroll-bar`).
 *
 * Instead of injecting runtime `<style>` tags into `<head>` (which violates
 * strict `style-src 'self'`), scroll-lock and pointer-event rules are shipped
 * statically in `src/styles/global.css` against `body[data-scroll-locked]` and
 * `block-interactivity-*` / `allow-interactivity-*` classes.
 */

export function stylesheetSingleton() {
  return {
    add: (_style: string) => {},
    remove: () => {},
  };
}

export function styleHookSingleton() {
  return (_styles: string, _isDynamic?: boolean) => {};
}

export function styleSingleton() {
  return function StaticStyleSheet(_props: { styles?: string; dynamic?: boolean }) {
    return null;
  };
}
