/**
 * src/name-prompt.ts
 * Owner: 01.  Spec: CONTRACT.md §0.17 E22, §5.4.2.
 *
 * The centred name dialog: the fallback for a create or a rename that has no
 * tree row to host the field, and for "Save as…".  The field is `inline-edit.ts`'s
 * own, so the filter, the flash and the messages are the app's one copy;
 * `commitOnBlur` is off, because clicking away from a dialog must cancel it, not
 * create a note the user was abandoning.
 */

import { attachNameEditor } from './inline-edit'

export interface NamePrompt {
  title: string
  initial: string
  select?: 'all' | 'stem'
  suffix?: string
  commit(name: string): Promise<void>
}

export function promptForName(p: NamePrompt): void {
  const back = document.createElement('div')
  back.setAttribute(
    'style',
    'position:fixed;inset:0;z-index:80;display:flex;align-items:flex-start;' +
      'justify-content:center;padding-top:140px;background:rgba(0,0,0,.35)'
  )
  const box = document.createElement('div')
  box.setAttribute(
    'style',
    // An undeclared custom property resolves to nothing, without an error: use
    // only tokens that `tokens.css` declares.
    'width:420px;padding:14px;border-radius:var(--radius-m);background:var(--bg-secondary);' +
      'border:1px solid var(--bg-modifier-border);box-shadow:var(--shadow-popover)'
  )
  const label = document.createElement('div')
  label.textContent = p.title
  label.setAttribute(
    'style',
    'font-size:var(--fs-ui-small);color:var(--text-muted);margin-bottom:8px'
  )
  const input = document.createElement('input')
  input.type = 'text'
  input.setAttribute(
    'style',
    'width:100%;box-sizing:border-box;padding:6px 8px;border-radius:5px;' +
      'background:var(--bg-primary);color:var(--text-normal);' +
      'border:1px solid var(--bg-modifier-border);font-size:var(--fs-ui-medium)'
  )
  box.append(label, input)
  back.append(box)
  document.body.appendChild(back)

  const handle = attachNameEditor(input, {
    initial: p.initial,
    ...(p.select ? { select: p.select } : {}),
    ...(p.suffix !== undefined ? { suffix: p.suffix } : {}),
    commitOnBlur: false,
    async onCommit(name: string) {
      // A throw is `{ok:false, message}` — `attachNameEditor` does that for us,
      // so a VaultError keeps the field open with the reason under it instead of
      // closing over a failure.
      await p.commit(name)
      back.remove()
      return { ok: true as const }
    },
    onCancel() {
      back.remove()
    },
  })
  handle.focus()
}
