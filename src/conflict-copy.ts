/**
 * src/conflict-copy.ts
 * Owner: 03.  Spec: CONTRACT.md §7.3 case 7 (*Keep mine*), §7.2 (a refused save).
 *
 * What a note and the journal do alike when a save is refused: put the other
 * version away before *Keep mine* writes over it, ask when that cannot be done,
 * and say why nothing was saved.
 *
 * It never imports `ipc.ts` (§6.4): the three calls come from the caller.
 */

import { basename, kindOf, MAX_NAME_BYTES, messageOf, parentOf, splitExt, utf8Length } from './inline-edit'
import { openModal } from './modal'

export interface CopyTransport {
  readNote(path: string): Promise<{ text: string; mtimeMs: number; flags: number }>
  createNote(parent: string, name?: string): Promise<{ path: string }>
  writeNote(
    path: string,
    text: string,
    flags: number,
    baseMtimeMs: number | null,
    create: boolean,
  ): Promise<{ mtimeMs: number }>
}

const NAME_TRIES = 32

/** `<stem>.conflict-<secs>.md`, then `-1`, `-2`.  The core knows this form.  The
 *  stem gives way when the whole name is too long, and only at a whole character. */
function copyName(path: string, secs: number, n: number): string {
  const name = basename(path)
  const { stem } = splitExt(name)
  const tail = '.conflict-' + secs + (n === 0 ? '' : '-' + n)
  let room = MAX_NAME_BYTES - utf8Length(tail + '.md')
  let kept = ''
  for (const ch of stem) {
    room -= utf8Length(ch)
    if (room < 0) break
    kept += ch
  }
  return kept + tail
}

/**
 * Copy the version of `path` that is on the disk to a new note beside it.
 *
 * The answer is the time of the version that is now safe: the base for the save
 * that replaces it, so that a still newer one is refused and not lost.  `null`: the
 * file is gone, there is nothing to put away.  An empty version needs no copy.
 *
 * REJECTS when there is no whole copy.  Then nothing may be overwritten before the
 * user has said so.
 */
export async function keepOtherVersion(t: CopyTransport, path: string): Promise<number | null> {
  let other: { text: string; mtimeMs: number; flags: number }
  try {
    other = await t.readNote(path)
  } catch (e) {
    if (kindOf(e) === 'notFound') return null
    throw e
  }
  if (other.text === '') return other.mtimeMs
  const secs = Math.floor(Date.now() / 1000)
  for (let n = 0; ; n++) {
    let copy: string
    try {
      copy = (await t.createNote(parentOf(path), copyName(path, secs, n))).path
    } catch (e) {
      if (kindOf(e) === 'alreadyExists' && n < NAME_TRIES) continue
      throw e
    }
    await t.writeNote(copy, other.text, other.flags, null, false)
    return other.mtimeMs
  }
}

/** The question when `keepOtherVersion` has failed.  FALSE also for a dialog that
 *  could not open: only a click on the button may overwrite. */
export async function confirmOverwriteWithoutCopy(): Promise<boolean> {
  const pick = await openModal({
    title: 'The other version could not be kept.',
    detail: 'Cairn could not make a copy of it. Overwrite it anyway?',
    buttons: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'overwrite', label: 'Overwrite it', destructive: true },
    ],
    defaultId: 'cancel',
  })
  return pick === 'overwrite'
}

/** Why a save was refused, for the bars that say so. */
export function saveProblem(err: unknown): string {
  const bytes = (err as { bytes?: unknown } | null)?.bytes
  if (kindOf(err) !== 'tooLarge' || typeof bytes !== 'number') return messageOf(err)
  // Rounded up: "8 MB, and 8 MB at most" would explain nothing.
  const mb = Math.ceil((bytes / (1024 * 1024)) * 10) / 10
  return 'It is ' + mb + ' MB, and a note can be 8 MB at most.'
}
