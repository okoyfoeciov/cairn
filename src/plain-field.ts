/**
 * Owner: 03 (docs/CONTRACT.md §6.4).  A field for a secret or a name, whose text
 * must stay as it was typed.  macOS changes what is typed: "omw" becomes "On my
 * way!", and quotes become curly.
 *
 * `autocorrect` is the one attribute that stops both (Chromium's
 * `allowedTextCheckingTypes`); `spellcheck` stops the quotes alone.  No attribute
 * stops the ". " that macOS makes of two spaces: app-main.mjs turns that off.
 */
export function plainField(el: HTMLElement): void {
  for (const name of ['autocomplete', 'autocorrect', 'autocapitalize']) el.setAttribute(name, 'off')
  el.spellcheck = false
}
