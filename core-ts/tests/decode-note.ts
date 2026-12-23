import assert from 'node:assert/strict'

import { decodeNote as decodeInPage } from '../../src/note_frame.js'

export interface PageNote {
  text: string
  mtimeMs: number
  flags: number
}

/** What the page makes of a frame, by its own decoder: there is no other one. */
export function decodeNote(frame: Uint8Array): PageNote {
  assert.equal(frame.byteLength, frame.buffer.byteLength, 'the frame is a part of a larger buffer')
  return decodeInPage(frame.buffer)
}
