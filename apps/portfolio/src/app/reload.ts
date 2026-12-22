/** On its own so that a test can stand in for it: jsdom cannot reload. */
export const reloadPage = (): void => window.location.reload();
