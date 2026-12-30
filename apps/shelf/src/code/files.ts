/** Larger files are refused, never cut short. */
export const LARGEST_FILE = 5 * 1024 * 1024;

export type ReadFile = { ok: true; name: string; text: string } | { ok: false; error: string };

export async function readTextFile(file: File): Promise<ReadFile> {
  if (file.size > LARGEST_FILE) {
    const size = (file.size / 1024 / 1024).toFixed(1);
    return { ok: false, error: `${file.name} is ${size} MB. The limit is 5 MB, so it was not opened.` };
  }
  try {
    return { ok: true, name: file.name, text: await file.text() };
  } catch {
    return { ok: false, error: `${file.name} could not be read.` };
  }
}

/** `340 B`, `1.2 KB` or `3.4 MB`, of a text as it is stored. */
export function sizeOf(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes < 1024) return `${bytes} B`;
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** `1 line`, `2,400 lines`. */
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

/** Gives the visitor a text as a file. */
export function download(text: string, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Some browsers read it only after the click, and save nothing when it is gone by then.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
