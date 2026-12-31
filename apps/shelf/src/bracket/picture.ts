import { notify } from "@/shell/notes.tsx";

/** The page's own colours, by the names its theme.css gives them. */
export function themeColours(): (name: string) => string {
  const style = window.getComputedStyle(document.documentElement);
  return (name) => style.getPropertyValue(`--${name}`).trim();
}

/** Draws a picture and gives it to the visitor as a file. */
export async function savePicture(
  name: string,
  width: number,
  height: number,
  draw: (context: CanvasRenderingContext2D) => void | Promise<void>,
): Promise<void> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  let blob: Blob | null = null;
  if (context) {
    try {
      await draw(context);
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    } catch {
      // Said below: a picture with a part missing is worse than none.
    }
  }
  if (!blob) return notify("This browser could not draw the picture.");
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Some browsers read it only after the click, and save nothing when it is gone by then.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify(`Saved as ${name}`);
}
