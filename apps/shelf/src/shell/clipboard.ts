/** Puts a text on the clipboard. False when the browser refuses, so that the page can say so. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyBySelection(text);
  }
}

/** For a browser that has no clipboard API, or refuses it to this page. */
function copyBySelection(text: string): boolean {
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.className = "off-screen";
  // Inside an open dialog, the rest of the page cannot take focus.
  const host = document.querySelector("dialog[open]") ?? document.body;
  const returnTo = document.activeElement;
  host.append(field);
  field.select();
  let isCopied = false;
  try {
    isCopied = document.execCommand("copy");
  } catch {
    // Refused as well.
  }
  field.remove();
  if (returnTo instanceof HTMLElement) returnTo.focus({ preventScroll: true });
  return isCopied;
}
