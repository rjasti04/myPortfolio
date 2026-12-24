/**
 * Takes the place of `react-style-singleton`, which Radix's menu uses to lock the
 * page's scrolling with a <style> element. The page's policy refuses those, and
 * Hunter's menus leave the page scrolling, so nothing is lost.
 */
export const stylesheetSingleton = () => ({ add: (_style: string) => {}, remove: () => {} });

export const styleHookSingleton = () => (_styles: string, _isDynamic?: boolean) => {};

export const styleSingleton = () =>
  function NoStyleElement(_props: { styles?: string; dynamic?: boolean }) {
    return null;
  };
