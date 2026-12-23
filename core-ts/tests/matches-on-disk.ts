import { lstatOrUndefined } from '../src/self-writes.ts'
import type { SelfWrites } from '../src/self-writes.ts'

/** Would an event for `abs` be taken for our own work, as the disk is now? */
export const matchesOnDisk = (selfWrites: SelfWrites, abs: string): boolean =>
  selfWrites.matches(abs, lstatOrUndefined(abs))
