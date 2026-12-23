/** The element that holds a group of the résumé, after its heading. The command palette and links use it. */
export const groupId = (heading: string): string =>
  `exp-${heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")}`;
