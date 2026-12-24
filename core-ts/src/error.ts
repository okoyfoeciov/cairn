/* The error every command answers with (CONTRACT §1.5). A Node error never
 * leaves the core: the page switches on `kind` and must not parse `message`. */

import { closeSync } from 'node:fs'
import { constants } from 'node:os'
import { getSystemErrorMap } from 'node:util'

import type { VaultError as PageError } from '../../src/ipc-types.ts'

/** The page's type without the two kinds that nothing here raises. */
export type VaultErrorWire = Exclude<PageError, { kind: 'noVault' | 'cancelled' }>

export type VaultErrorKind = VaultErrorWire['kind']

/** What the operating system calls each errno. libuv's own wording differs, and
 *  this text reaches the user in the error bars. */
const OS_TEXT: Readonly<Record<string, string>> = {
  EPERM: 'Operation not permitted',
  ENOENT: 'No such file or directory',
  EIO: 'Input/output error',
  ENXIO: 'No such device or address',
  EBADF: 'Bad file descriptor',
  ENOMEM: 'Cannot allocate memory',
  EACCES: 'Permission denied',
  EBUSY: 'Device or resource busy',
  EEXIST: 'File exists',
  EXDEV: 'Invalid cross-device link',
  ENOTDIR: 'Not a directory',
  EISDIR: 'Is a directory',
  EINVAL: 'Invalid argument',
  ENFILE: 'Too many open files in system',
  EMFILE: 'Too many open files',
  ETXTBSY: 'Text file busy',
  EFBIG: 'File too large',
  ENOSPC: 'No space left on device',
  EROFS: 'Read-only file system',
  EMLINK: 'Too many links',
  ENAMETOOLONG: 'File name too long',
  ENOTEMPTY: 'Directory not empty',
  ELOOP: 'Too many levels of symbolic links',
  ESTALE: 'Stale file handle',
  EDQUOT: 'Disk quota exceeded',
  ETIMEDOUT: 'Connection timed out',
  EINTR: 'Interrupted system call',
  EAGAIN: 'Resource temporarily unavailable',
  EFAULT: 'Bad address',
  ENODEV: 'No such device',
  ESPIPE: 'Illegal seek',
  EPIPE: 'Broken pipe',
  EDEADLK: 'Resource deadlock avoided',
  ENOLCK: 'No locks available',
  ENOSYS: 'Function not implemented',
  ENODATA: 'No data available',
  EPROTO: 'Protocol error',
  EOVERFLOW: 'Value too large for defined data type',
  EOPNOTSUPP: 'Operation not supported',
  ENETUNREACH: 'Network is unreachable',
  ECONNABORTED: 'Software caused connection abort',
  ECONNRESET: 'Connection reset by peer',
  ENOTCONN: 'Transport endpoint is not connected',
  ECONNREFUSED: 'Connection refused',
  EHOSTUNREACH: 'No route to host',
}

/** Where macOS words it differently. */
const MAC_TEXT: Readonly<Record<string, string>> = {
  ENXIO: 'Device not configured',
  EBUSY: 'Resource busy',
  EXDEV: 'Cross-device link',
  ETIMEDOUT: 'Operation timed out',
  EDQUOT: 'Disc quota exceeded',
  ESTALE: 'Stale NFS file handle',
}

/** By number, because libuv has no name for some of these (EDQUOT, ESTALE). */
const TEXT_BY_ERRNO: ReadonlyMap<number, string> = new Map(
  Object.entries(constants.errno).flatMap(([name, n]) => {
    const text = (process.platform === 'darwin' ? MAC_TEXT[name] : undefined) ?? OS_TEXT[name]
    return text === undefined ? [] : [[n, text] as const]
  })
)

/** For a sentence of our own. What the page switches on is a `VaultError`. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function errnoName(e: unknown): string | undefined {
  const code = (e as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' ? code : undefined
}

/** `{ code, message }` for an `io` error: the positive errno (0 when there is
 *  none) and the operating system's own words. */
export function osError(e: unknown): { code: number; message: string } {
  const err = e as NodeJS.ErrnoException | null
  const errno = typeof err?.errno === 'number' ? err.errno : 0
  if (errno === 0) return { code: 0, message: errorText(e) }
  const text = TEXT_BY_ERRNO.get(-errno) ?? getSystemErrorMap().get(errno)?.[1] ?? String(err?.message)
  return { code: -errno, message: `${text} (os error ${-errno})` }
}

export class VaultError extends Error {
  readonly wire: VaultErrorWire

  constructor(wire: VaultErrorWire) {
    super(describe(wire))
    this.name = 'VaultError'
    this.wire = wire
  }

  get kind(): VaultErrorKind {
    return this.wire.kind
  }

  static notFound(path: string): VaultError {
    return new VaultError({ kind: 'notFound', path })
  }
  static alreadyExists(path: string): VaultError {
    return new VaultError({ kind: 'alreadyExists', path })
  }
  static notADirectory(path: string): VaultError {
    return new VaultError({ kind: 'notADirectory', path })
  }
  static notUtf8(path: string): VaultError {
    return new VaultError({ kind: 'notUtf8', path })
  }
  static tooLarge(path: string, bytes: number, limit: number): VaultError {
    return new VaultError({ kind: 'tooLarge', path, bytes, limit })
  }
  static invalidName(name: string, reason: string): VaultError {
    return new VaultError({ kind: 'invalidName', name, reason })
  }
  static invalidPath(path: string, reason: string): VaultError {
    return new VaultError({ kind: 'invalidPath', path, reason })
  }
  static conflict(path: string, diskMtimeMs: number): VaultError {
    return new VaultError({ kind: 'conflict', path, diskMtimeMs })
  }
  static trashUnavailable(path: string, message: string): VaultError {
    return new VaultError({ kind: 'trashUnavailable', path, message })
  }
  /** A delete that ended halfway: a full copy is in the trash, and the original
   *  could not be deleted, or a folder only in part. */
  static originalLeft(path: string, message: string): VaultError {
    return new VaultError({ kind: 'originalLeft', path, message })
  }

  /** ALWAYS `io`, whatever the errno. For an operation on something other than
   *  the path the caller asked for (a temp file, a parent folder), so an ENOENT
   *  on our own scratch file is never reported as "your note is missing". */
  static io(path: string, e: unknown): VaultError {
    return new VaultError({ kind: 'io', path, ...osError(e) })
  }

  /** Only right when `path` is the thing the call was about. */
  static fromIo(path: string, e: unknown): VaultError {
    const name = errnoName(e)
    if (name === 'ENOENT') return VaultError.notFound(path)
    if (name === 'EEXIST') return VaultError.alreadyExists(path)
    return VaultError.io(path, e)
  }
}

/** One line for a person: the log line, and the page's fallback text. */
function describe(w: VaultErrorWire): string {
  switch (w.kind) {
    case 'notFound':
      return `“${w.path}” no longer exists.`
    case 'alreadyExists':
      return `“${w.path}” already exists.`
    case 'notADirectory':
      return `“${w.path}” is not a folder.`
    case 'notUtf8':
      return `“${w.path}” is not valid UTF-8 text, so it cannot be opened without changing its bytes.`
    case 'tooLarge':
      return `“${w.path}” is ${humanBytes(w.bytes)} — too large to open (the limit is ${humanBytes(w.limit)}).`
    case 'invalidName':
      return `“${w.name}” is not a usable name: ${w.reason}.`
    case 'invalidPath':
      return `“${w.path}” is not a usable path: ${w.reason}.`
    case 'conflict':
      return `“${w.path}” was changed by another application since it was opened.`
    case 'trashUnavailable':
      return `“${w.path}” could not be moved to the Trash: ${w.message}`
    case 'originalLeft':
      return `A full copy of “${w.path}” is in the Trash, but the original could not be deleted: ${w.message}`
    case 'io':
      return w.path === '' ? w.message : `“${w.path}”: ${w.message}`
  }
}

/** Binary units, because every size limit here is a binary number. */
function humanBytes(n: number): string {
  const KIB = 1024
  const MIB = 1024 * KIB
  if (n >= MIB) {
    const tenths = Math.floor(((n % MIB) * 10) / MIB)
    const whole = Math.floor(n / MIB)
    return tenths === 0 ? `${whole} MB` : `${whole}.${tenths} MB`
  }
  return n >= KIB ? `${Math.floor(n / KIB)} KB` : `${n} bytes`
}

/* ── around one file system call ──────────────────────────────────────────── */

/** `path` is what the caller asked about: when it is missing or in the way, the
 *  error says so. */
export function about<R>(path: string, run: () => R): R {
  try {
    return run()
  } catch (e) {
    throw VaultError.fromIo(path, e)
  }
}

/** For a step on the way, where a missing file is not "your note is gone". */
export function orIo<R>(path: string | Buffer, run: () => R): R {
  try {
    return run()
  } catch (e) {
    throw VaultError.io(path.toString(), e)
  }
}

/** For a handle that was only read, or is a folder. The work is done, and an error
 *  here would call it a failure. Not for a file that was written: there it can mean
 *  that the text is not on the disk. */
export const closeQuietly = (fd: number): void => quietly(() => closeSync(fd))

/** For a step after which there is nothing to tell: it was only worth trying, or
 *  an earlier error matters more. */
export function quietly(run: () => void): void {
  try {
    run()
  } catch {
    /* Ignored on purpose; see the caller. */
  }
}
