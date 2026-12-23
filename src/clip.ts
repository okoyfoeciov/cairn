/**
 * Owner: 03 (docs/CONTRACT.md §6.4).  The clipboard's text, for the two viewer
 * menus and `Copy file content`: the browser's clipboard and the shell's
 * commands 23 and 26, in the one order that works.
 */

/** What Paste would insert, or '' when nothing can be read.  The shell answers
 *  first: the page has no `clipboard-read` permission, so its own `readText()`
 *  rejects and serves only a transport without the command. */
export async function probeClipboard(read?: () => Promise<string>): Promise<string> {
  try {
    return read ? await read() : await navigator.clipboard.readText()
  } catch {
    return ''
  }
}

/**
 * Copy.  `navigator.clipboard` goes first because it has no length limit, while
 * command 23 refuses more than 4096 characters.  It rejects in an unfocused
 * window ("Document is not focused"), and the command, which has no focus
 * requirement, takes over there instead of the copy failing silently.
 *
 * NOT `async`, and `writeText` is reached before anything else: the browser
 * allows it only inside the click that asked for it.
 *
 * `onError` gets the command's failure, or null when there is no command.
 */
export function writeClipboard(
  text: string,
  ipcWrite: ((text: string) => Promise<void>) | undefined,
  onError: (err: unknown) => void,
): void {
  const fallback = (): void => {
    if (ipcWrite) void ipcWrite(text).catch(onError)
    else onError(null)
  }
  try {
    void navigator.clipboard.writeText(text).catch(fallback)
  } catch {
    // No `navigator.clipboard` at all is a throw, not a rejection.
    fallback()
  }
}
