/**
 * Owner: 03 (docs/CONTRACT.md §6.4).  A field for a secret or a name, whose text
 * must stay as it was typed.  macOS changes what is typed: "omw" becomes "On my
 * way!", quotes become curly, and a second space becomes ". ".
 *
 * `autocorrect` is the one attribute that stops the first two (Chromium's
 * `allowedTextCheckingTypes`); `spellcheck` stops the quotes alone.  No attribute
 * stops the last one: the system's own input method sends it as typed text.  So it
 * is turned back into the space here, as CodeMirror does in a note.
 */
export function plainField(el: HTMLElement): void {
  for (const name of ['autocomplete', 'autocorrect', 'autocapitalize']) el.setAttribute(name, 'off')
  el.spellcheck = false
  // The system sends its ". " before the key press of the second space, so the last
  // key is then the first space.  After any other key a full stop is the user's own.
  let space = false
  el.addEventListener('keydown', (ev) => { space = ev.key === ' ' })
  el.addEventListener('beforeinput', (ev) => {
    if (!space || !ev.cancelable || !/^\. ?$/.test(ev.data ?? '') || !/^[ \u00a0]$/.test(selected(el))) return
    ev.preventDefault()
    // Not `setRangeText`: this keeps Undo, and tells the form that its text changed.
    document.execCommand('insertText', false, (ev.data ?? '').replace('.', ' ').padStart(2))
  })
}

function selected(el: HTMLElement): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
  }
  return String(getSelection())
}
