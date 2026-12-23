/** The name a `Content-Disposition` header gives a file, without any path, or null. */
export function filenameFrom(disposition: string | null): string | null {
  if (!disposition) return null;
  const encoded = /filename\*\s*=\s*utf-8''([^;]+)/i.exec(disposition)?.[1]?.trim();
  let name: string | undefined;
  try {
    name = encoded && decodeURIComponent(encoded);
  } catch {
    // Not encoded as it says. The plain name follows.
  }
  if (!name) {
    const plain = /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]+)/i.exec(disposition);
    name = plain?.[1] ?? plain?.[2];
  }
  return (
    name
      // eslint-disable-next-line no-control-regex
      ?.replace(/[\u0000-\u001f\u007f]/g, "")
      .split(/[\\/]/)
      .pop()
      ?.trim() || null
  );
}

/** `hunter-applications-20261223.csv`, where the server names no file. */
export const fallbackFilename = (format: string, now = new Date()): string =>
  `hunter-applications-${now.toISOString().slice(0, 10).replaceAll("-", "")}.${format}`;

/** Saves a file that was fetched with the session. */
export function saveFile(blob: Blob, name: string): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  // The browser has to have started reading it.
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
