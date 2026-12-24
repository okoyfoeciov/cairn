/**
 * Owner: 03 (docs/CONTRACT.md §6.4).  The form that writes one credential: a
 * label, a comment and the secret, for Add in the `totp` widget and for Add and
 * Edit in the secrets viewer.
 *
 * This file knows the fields and the keys.  What a caller keeps is its own rule
 * for refusing what was typed and its own write into the document (`submit`).
 */

/** Written out in full by each caller, so a class name in the CSS or in a probe
 *  can be searched for. */
export interface FormClasses {
  readonly form: string
  readonly row: string
  readonly label: string
  readonly comment: string
  readonly secret: string
  readonly save: string
  readonly cancel: string
  readonly msg: string
}

/** What the fields hold.  `secret` is untouched: spaces may be part of it. */
export interface FormValues {
  readonly label: string
  readonly comment: string
  readonly secret: string
}

/** Where the caret is: 0 the label, 1 the comment, 2 the secret. */
export interface FormCaret {
  readonly field: number
  readonly from: number
  readonly to: number
}

export interface CredentialForm {
  readonly el: HTMLElement
  open(): void
  close(): void
  /** Null when the caret is not in this form. */
  caret(): FormCaret | null
  /** Open with what was typed before, in a form that is gone.  Nobody asked to see
   *  the secret now, so it is dots until the user clicks it or types in it. */
  restore(v: FormValues): void
  /** The caret goes back to where it was.  Only when the form is on the page. */
  focus(at: FormCaret): void
}

const EMPTY: FormValues = { label: '', comment: '', secret: '' }

export function credentialForm(o: {
  classes: FormClasses
  /** The label's example. */
  hint: string
  /** The secret is a seed (one line) or free text (a textarea). */
  field: 'seed' | 'text'
  /** Given: this is an Add form.  The button is away while the form is open,
   *  and the fields are cleared when it closes. */
  addBtn?: HTMLElement
  /** An Edit form's fields, read each time it opens. */
  prefill?: () => FormValues
  /** Write the entry and answer null, or answer why not: the message is shown
   *  and the form stays open. */
  submit: (v: FormValues) => string | null
  /** What was typed, at every change of a field.  Null: nothing that could be
   *  lost, also because the form was sent or cancelled. */
  onText?: (v: FormValues | null) => void
}): CredentialForm {
  const el = document.createElement('div')
  el.className = o.classes.form
  el.hidden = true

  const label = document.createElement('input')
  label.className = o.classes.label
  label.type = 'text'
  label.placeholder = 'Label (e.g. ' + o.hint + ')'

  const comment = document.createElement('input')
  comment.className = o.classes.comment
  comment.type = 'text'
  comment.placeholder = 'Comment (optional, e.g. for work)'
  comment.autocomplete = 'off'
  comment.spellcheck = false

  let secret: HTMLInputElement | HTMLTextAreaElement
  if (o.field === 'seed') {
    secret = document.createElement('input')
    secret.type = 'text'
    secret.placeholder = 'Base32 secret, or otpauth://totp/… URI'
  } else {
    secret = document.createElement('textarea')
    secret.rows = 3
    if (o.addBtn) secret.placeholder = 'Secret text — one line or many'
  }
  secret.className = o.classes.secret
  // No autofill offer on a secret, and no red squiggle under it.
  secret.autocomplete = 'off'
  secret.spellcheck = false

  const save = button(o.classes.save, o.addBtn ? 'Add' : 'Save')
  const cancel = button(o.classes.cancel, 'Cancel')
  const msg = document.createElement('span')
  msg.className = o.classes.msg

  const row = document.createElement('div')
  row.className = o.classes.row
  row.append(label, comment, secret, save, cancel)
  el.append(row, msg)

  const fill = (v: FormValues): void => {
    label.value = v.label
    comment.value = v.comment
    secret.value = v.secret
    msg.textContent = ''
  }
  const values = (): FormValues => ({ label: label.value, comment: comment.value, secret: secret.value })
  /** The fields as the form opened, before anything was typed. */
  let start = EMPTY
  const mask = (on: boolean): void => { secret.classList.toggle('is-masked', on) }
  const unfold = (): void => {
    mask(false)
    fill(o.prefill?.() ?? EMPTY)
    // Read back: a field can change the line ends of what it is given.
    start = values()
    el.hidden = false
    if (o.addBtn) o.addBtn.hidden = true
  }
  const open = (): void => {
    unfold()
    label.focus()
  }
  const close = (): void => {
    el.hidden = true
    if (o.addBtn) {
      o.addBtn.hidden = false
      fill(EMPTY)
    }
    o.onText?.(null)
  }
  const commit = (): void => {
    const problem = o.submit({ label: label.value.trim(), comment: comment.value.trim(), secret: secret.value })
    if (problem === null) close()
    else msg.textContent = problem
  }

  save.addEventListener('click', (ev) => { ev.preventDefault(); commit() })
  cancel.addEventListener('click', (ev) => { ev.preventDefault(); close() })
  const inputs = [label, comment, secret]
  for (const input of inputs as HTMLElement[]) {
    input.addEventListener('input', () => {
      const v = values()
      const none = v.label + v.comment + v.secret === ''
      const same = v.label === start.label && v.comment === start.comment && v.secret === start.secret
      o.onText?.(none || same ? null : v)
    })
    const text = input === secret && o.field === 'text'
    input.addEventListener('keydown', (ev) => {
      // F79: the Return or Escape that ends an IME composition belongs to the IME.
      if (ev.isComposing || ev.keyCode === 229) return
      // In the text Enter is a newline of the secret, so Ctrl/Cmd+Enter commits.
      const commits = !text || ev.metaKey || ev.ctrlKey
      if (ev.key === 'Enter' && commits) { ev.preventDefault(); commit() }
      else if (ev.key === 'Escape') { ev.preventDefault(); close() }
    })
  }

  // Not at the focus: a window that is looked at again gives it back by itself.
  for (const type of ['pointerdown', 'input']) secret.addEventListener(type, () => mask(false))

  const caret = (): FormCaret | null => {
    const field = inputs.findIndex((i) => i === document.activeElement)
    const at = inputs[field]
    return at ? { field, from: at.selectionStart ?? 0, to: at.selectionEnd ?? 0 } : null
  }
  const restore = (v: FormValues): void => {
    unfold()
    fill(v)
    mask(true)
  }
  const focus = (at: FormCaret): void => {
    const input = inputs[at.field]
    if (!input) return
    input.focus({ preventScroll: true })
    try {
      input.setSelectionRange(at.from, at.to)
    } catch {
      /* a shim field may not implement selection */
    }
  }

  return { el, open, close, caret, restore, focus }
}

function button(cls: string, text: string): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.className = cls
  btn.type = 'button'
  btn.textContent = text
  return btn
}
