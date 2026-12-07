/**
 * src/preview.ts
 * Owner: 03.  Spec: CONTRACT.md E112 — the preview of a file that is neither
 * a note nor a book (an "attachment").
 *
 * A PREVIEW, NOT A VIEWER.  The user's purpose is to confirm the file is in
 * the vault; seeing a picture, a page, a clip or a listing is the bonus.  So
 * there is no toolbar, no zoom, no open-with, and nothing is written: the
 * only state this surface leaves behind is `lastNote`, which `main.ts` owns.
 *
 * THE TAKEOVER SHAPE IS THE READER'S.  One `#preview` host beside `#ed` in
 * the editor pane, hidden until a file is shown, and `.is-preview` on the
 * pane hides the CodeMirror host meanwhile.  It owns ONE scroller,
 * `.pv-scroller`, which holds every kind except the PDF frame (whose viewer
 * scrolls inside its own document).
 *
 * BYTES ARRIVE THROUGH `main.ts` (command 30, `read_file`); this file never
 * imports `ipc.ts`.  The first read is a 1 MiB head: enough to sniff, to show
 * a text file's start, and to answer "is it there" for every banner.  Media,
 * PDF and ZIP take the whole file, up to the core's 256 MiB cap.
 *
 * EVERYTHING A SHOWN FILE HOLDS IS RELEASED WHEN IT STOPS SHOWING — replace,
 * close, reset and hide alike: media is paused and its `src` dropped (Obsidian
 * `Qv`: a media element keeps decoding, and keeps its buffer, until it is
 * told to stop), every object URL is revoked, and no byte array is kept.  A
 * hidden preview therefore re-reads when it is shown again.
 *
 * NO `innerHTML` (§6.1).  A text file, an HTML file and an SVG source all
 * land through `textContent`; the lock mark is icons.ts's own glyph.
 */

import { basename, splitExt } from './inline-edit'
import { paintIcons } from './icons'
import type { FileRead } from './ipc'

/** The first read: sniffing, a text file's head, every banner. */
export const HEAD_BYTES = 1024 * 1024
/** The core's cap for one `read_file` (MAX_FILE_BYTES); a bigger file gets the
 *  too-large banner rather than a refusal. */
export const MAX_PREVIEW_BYTES = 256 * 1024 * 1024
/** Rows a ZIP listing draws before "… and N more". */
export const ZIP_ROW_CAP = 1000
/** git's window for the NUL test (`FIRST_FEW_BYTES`). */
const NUL_WINDOW = 8192

/* VS Code's wording, adapted: "in the text editor" is not where this is. */
export const MSG_BINARY =
  'The file is not displayed because it is either binary or uses an unsupported text encoding.'
export const MSG_UNSUPPORTED = 'The file is not displayed because its format is not supported.'
export const MSG_TOO_LARGE = 'The file is not displayed because it is too large to preview.'
export const MSG_EMPTY = 'The file is empty.'

export type PreviewKind = 'image' | 'audio' | 'video' | 'pdf' | 'archive' | 'text'

/* Obsidian 1.13.7's own lists (app.js `hb`/`pb`/`db`/`fb`), plus the [C]
 * additions measured to play in this engine: `ico`; `aac`, `weba`; `m4v`. */
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  bmp: 'image/bmp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  // Measured: an untyped SVG blob does not decode.
  svg: 'image/svg+xml',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
}
const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', '3gp', 'flac', 'ogg', 'oga', 'opus', 'aac', 'weba'])
const VIDEO_EXTS = new Set(['mp4', 'webm', 'ogv', 'mov', 'mkv', 'm4v'])
const ARCHIVE_EXTS = new Set(['zip', 'cbz'])

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0): boolean => {
  if (b.length < at + sig.length) return false
  for (let i = 0; i < sig.length; i++) if (b[at + i] !== sig[i]) return false
  return true
}
const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0))

/**
 * What a file previews as.  The extension decides (lowercased, Obsidian's
 * last-dot rule); only an extension that maps to nothing is sniffed, so a
 * `.txt` holding a PNG shows the picture and a `.png` that is not one gets the
 * unsupported banner from the decoder.  `mime` is set for an image only.
 */
export function previewKind(name: string, head: Uint8Array): { kind: PreviewKind; mime: string } {
  const ext = splitExt(basename(name)).ext.toLowerCase()
  const image = IMAGE_TYPES[ext]
  if (image !== undefined) return { kind: 'image', mime: image }
  if (AUDIO_EXTS.has(ext)) return { kind: 'audio', mime: '' }
  if (VIDEO_EXTS.has(ext)) return { kind: 'video', mime: '' }
  if (ext === 'pdf') return { kind: 'pdf', mime: '' }
  if (ARCHIVE_EXTS.has(ext)) return { kind: 'archive', mime: '' }
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: 'image', mime: 'image/png' }
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg' }
  if (startsWith(head, ascii('GIF8'))) return { kind: 'image', mime: 'image/gif' }
  if (startsWith(head, ascii('RIFF')) && startsWith(head, ascii('WEBP'), 8)) return { kind: 'image', mime: 'image/webp' }
  if (startsWith(head, ascii('%PDF-'))) return { kind: 'pdf', mime: '' }
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06])) {
    return { kind: 'archive', mime: '' }
  }
  return { kind: 'text', mime: '' }
}

/** Drop a UTF-8 sequence the read cut in half (at most 3 bytes): a head that
 *  ends mid-character is a truncated prefix, not invalid text. */
export function trimSplitUtf8(b: Uint8Array): Uint8Array {
  const n = b.length
  let i = n - 1
  let back = 0
  while (i >= 0 && back < 3 && ((b[i] ?? 0) & 0xc0) === 0x80) {
    i--
    back++
  }
  if (i < 0) return b
  const lead = b[i] ?? 0
  const need = lead >= 0xf8 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
  return need > 1 && i + need > n ? b.subarray(0, i) : b
}

function decodeUtf16(b: Uint8Array, encoding: 'utf-16le' | 'utf-16be', truncated: boolean): string {
  let n = b.length
  if (truncated) {
    n -= n % 2
    // A high surrogate whose partner the read cut off.
    const hi = encoding === 'utf-16le' ? b[n - 1] : b[n - 2]
    if (n >= 4 && hi !== undefined && hi >= 0xd8 && hi <= 0xdb) n -= 2
  }
  return new TextDecoder(encoding).decode(b.subarray(0, n))
}

/**
 * The text sniff.  A BOM decides the encoding; without one, a NUL in the first
 * 8 KiB is binary (git's rule) and anything that is not valid UTF-8 is binary
 * too (VS Code would guess an encoding; a preview does not).  `truncated`
 * says the head is a prefix of a longer file.  `null` = show the binary banner.
 */
export function decodeTextHead(head: Uint8Array, truncated: boolean): string | null {
  try {
    if (startsWith(head, [0xef, 0xbb, 0xbf])) {
      return new TextDecoder('utf-8').decode(truncated ? trimSplitUtf8(head) : head)
    }
    if (startsWith(head, [0xff, 0xfe])) return decodeUtf16(head, 'utf-16le', truncated)
    if (startsWith(head, [0xfe, 0xff])) return decodeUtf16(head, 'utf-16be', truncated)
    const end = Math.min(head.length, NUL_WINDOW)
    for (let i = 0; i < end; i++) if (head[i] === 0) return null
    return new TextDecoder('utf-8', { fatal: true }).decode(truncated ? trimSplitUtf8(head) : head)
  } catch {
    return null
  }
}

/** Obsidian's file-size formatter (`Id`, app.js 1.13.7), transcribed with its
 *  rounding: 1024 steps, "0 B", whole bytes, two decimals from KB up, `,`
 *  between thousands, a space before the unit. */
export function formatSize(bytes: number): string {
  if (!(bytes > 0)) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let u = units.length - 1
  for (let i = 0; i < units.length; i++) {
    if (bytes < Math.pow(1024, i + 1)) {
      u = i
      break
    }
  }
  const v = bytes / Math.pow(1024, u)
  const places = u === 0 ? 0 : 2
  const whole = String(parseInt(v.toFixed(places), 10))
  const head = whole.length > 3 ? whole.length % 3 : 0
  const grouped =
    (head ? whole.slice(0, head) + ',' : '') + whole.slice(head).replace(/(\d{3})(?=\d)/g, '$1,')
  const frac = places ? '.' + Math.abs(v - Math.floor(v)).toFixed(places).slice(2) : ''
  return grouped + frac + ' ' + units[u]
}

/* ── ZIP: the central directory, read for a listing and nothing else ────── */

export interface ZipRow {
  name: string
  size: number
  dir: boolean
  encrypted: boolean
}

export interface ZipListing {
  /** Every entry the end record counts. */
  count: number
  /** Sum of the entries' declared uncompressed sizes (a claim, not a fact). */
  total: number
  /** The first `ZIP_ROW_CAP` entries, in directory order. */
  rows: ZipRow[]
}

/** CP437's upper half: a name without the UTF-8 flag that is not UTF-8 anyway
 *  is DOS's code page (APPNOTE appendix D). */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ '

function zipName(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return new TextDecoder('utf-8').decode(bytes)
  try {
    // Many tools write UTF-8 without setting the flag.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    let out = ''
    for (const b of bytes) out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH.charAt(b - 0x80)
    return out
  }
}

/** A ZIP's listing from its central directory.  Throws on anything it cannot
 *  list faithfully — ZIP64, a split archive, a damaged directory — so the
 *  caller shows a banner rather than a wrong list.  Nothing is extracted. */
export function listZip(bytes: Uint8Array): ZipListing {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const len = bytes.byteLength
  const u16 = (at: number): number => {
    if (at < 0 || at + 2 > len) throw new Error('zip: truncated')
    return view.getUint16(at, true)
  }
  const u32 = (at: number): number => {
    if (at < 0 || at + 4 > len) throw new Error('zip: truncated')
    return view.getUint32(at, true)
  }
  if (len < 22) throw new Error('zip: too small')
  // The end record is 22 bytes plus a comment of at most 65,535, and it is the
  // LAST structure: a `PK\5\6` inside the comment is not it.
  let eocd = -1
  for (let at = len - 22, floor = Math.max(0, len - 22 - 0xffff); at >= floor; at--) {
    if (u32(at) === 0x0605_4b50 && at + 22 + u16(at + 20) === len) {
      eocd = at
      break
    }
  }
  if (eocd < 0) throw new Error('zip: no end record')
  if (eocd >= 20 && u32(eocd - 20) === 0x0706_4b50) throw new Error('zip: ZIP64')
  if (u16(eocd + 4) !== 0 || u16(eocd + 6) !== 0) throw new Error('zip: split archive')
  const count = u16(eocd + 10)
  const dirSize = u32(eocd + 12)
  const dirAt = u32(eocd + 16)
  if (count === 0xffff || dirSize === 0xffff_ffff || dirAt === 0xffff_ffff) throw new Error('zip: ZIP64')
  // A self-extracting stub or other prefix shifts every offset by its length.
  const shift = eocd - (dirAt + dirSize)
  if (shift < 0) throw new Error('zip: directory runs past its end record')
  let at = dirAt + shift
  const rows: ZipRow[] = []
  let total = 0
  for (let k = 0; k < count; k++) {
    if (u32(at) !== 0x0201_4b50) throw new Error('zip: damaged directory')
    const flags = u16(at + 8)
    const compressed = u32(at + 20)
    const size = u32(at + 24)
    const nameLen = u16(at + 28)
    const extraLen = u16(at + 30)
    const commentLen = u16(at + 32)
    if (compressed === 0xffff_ffff || size === 0xffff_ffff || u32(at + 42) === 0xffff_ffff) {
      throw new Error('zip: ZIP64')
    }
    const nameAt = at + 46
    if (nameAt + nameLen > len) throw new Error('zip: damaged name')
    if (rows.length < ZIP_ROW_CAP) {
      const name = zipName(bytes.subarray(nameAt, nameAt + nameLen), (flags & 0x0800) !== 0)
      rows.push({
        name,
        size,
        dir: name.endsWith('/'),
        // Bit 0 is encryption; bit 6 is strong encryption, which implies it.
        encrypted: (flags & 0x0041) !== 0,
      })
    }
    total += size
    at = nameAt + nameLen + extraLen + commentLen
  }
  return { count, total, rows }
}

/* ── the surface ───────────────────────────────────────────────────────── */

export interface PreviewTransport {
  readFile(path: string, maxBytes: number): Promise<FileRead>
}

export interface PreviewDeps {
  transport: PreviewTransport
  onError(err: unknown, context: string): void
}

export interface PreviewView {
  /** Read and show a file.  `false` means the read failed and the previous
   *  surface is still showing; a banner counts as shown (`true`). */
  open(path: string): Promise<boolean>
  /** Cancel an in-flight open without touching what is showing. */
  cancelOpen(): void
  /** Show what is loaded again (a no-op once `hide` released it). */
  show(): void
  /** Step aside, releasing media and URLs; the path is kept. */
  hide(): void
  close(): void
  reset(): void
  visible(): boolean
  path(): string | null
  /** Adopt a rename/move of the shown file. */
  adoptPath(path: string): void
  /** The row vanished from the tree: keep what is shown, re-read next time. */
  lost(): void
  destroy(): void
}

/** What one open built, before it is put on screen. */
interface Built {
  node: HTMLElement
  /** `pv-is-pdf` / `pv-is-message` on the scroller, or ''. */
  mode: '' | 'pdf' | 'message'
  url: string | null
  /** A banner's detail line and the size it names, so a rename relabels it. */
  detail?: { el: HTMLElement; size: number }
  /** Wires the events that can turn the content into a banner later. */
  arm?: () => void
}

export function mountPreview(pane: HTMLElement, deps: PreviewDeps): PreviewView {
  const doc = pane.ownerDocument

  const root = doc.createElement('section')
  root.setAttribute('id', 'preview')
  root.className = 'pv'
  root.hidden = true
  root.setAttribute('aria-label', 'File preview')
  const scroller = doc.createElement('div')
  scroller.className = 'pv-scroller'
  scroller.tabIndex = 0
  root.append(scroller)
  pane.append(root)

  /** The path on screen (or kept across a hide); null once closed. */
  let current: string | null = null
  /** Content for `current` is in the scroller. */
  let loaded = false
  let orphaned = false
  /** Bumped by every open/cancel/close; an older open drops its result. */
  let openSeq = 0
  /** Bumped whenever the scroller's content is replaced or released; a media
   *  event from an older generation is ignored. */
  let gen = 0
  let url: string | null = null
  let media: HTMLMediaElement[] = []
  /** The banner's detail line and the size it names, so a rename relabels it. */
  let detail: { el: HTMLElement; size: number } | null = null

  function releaseMedia(el: HTMLMediaElement): void {
    // Obsidian's `Qv`: pause, drop the source, and load() so the element lets
    // go of its decoder and buffer now rather than at collection.
    el.pause()
    el.removeAttribute('src')
    el.load()
  }

  function release(): void {
    gen++
    for (const el of media) releaseMedia(el)
    media = []
    if (url !== null) URL.revokeObjectURL(url)
    url = null
    detail = null
    scroller.textContent = ''
    scroller.classList.remove('pv-is-pdf', 'pv-is-message')
    loaded = false
  }

  function banner(message: string, name: string, size: number): Built {
    const box = doc.createElement('div')
    box.className = 'pv-message'
    const text = doc.createElement('p')
    text.className = 'pv-message-text'
    text.textContent = message
    const line = doc.createElement('p')
    line.className = 'pv-message-detail'
    line.textContent = name + ' · ' + formatSize(size)
    box.append(text, line)
    return { node: box, mode: 'message', url: null, detail: { el: line, size } }
  }

  function put(b: Built, path: string): void {
    release()
    scroller.append(b.node)
    if (b.mode !== '') scroller.classList.add(b.mode === 'pdf' ? 'pv-is-pdf' : 'pv-is-message')
    url = b.url
    detail = b.detail ?? null
    current = path
    loaded = true
    orphaned = false
    scroller.scrollTop = 0
    root.hidden = false
    pane.classList.add('is-preview')
    b.arm?.()
  }

  /** A media or image failure after the content went up: same path, banner. */
  function failLater(at: number, size: number): void {
    if (at !== gen || current === null) return
    put(banner(MSG_UNSUPPORTED, basename(current), size), current)
  }

  function mediaElement(tag: 'audio' | 'video', src: string): HTMLMediaElement {
    const el = doc.createElement(tag)
    el.className = 'pv-media'
    el.setAttribute('controls', '')
    // A download from here would be cancelled by the shell (it downloads
    // nothing), so the menu row would be an inert control (§9 E4).
    el.setAttribute('controlslist', 'nodownload')
    if (tag === 'video') el.setAttribute('preload', 'metadata')
    el.setAttribute('src', src)
    return el
  }

  async function build(path: string, head: FileRead, seq: number): Promise<Built | null> {
    const name = basename(path)
    const size = head.size
    if (size === 0) return banner(MSG_EMPTY, name, size)
    const { kind, mime } = previewKind(name, head.bytes)
    if (kind === 'text') {
      const truncated = size > head.bytes.length
      const text = decodeTextHead(head.bytes, truncated)
      if (text === null) return banner(MSG_BINARY, name, size)
      const box = doc.createElement('div')
      box.className = 'pv-textbox'
      if (truncated) {
        const note = doc.createElement('p')
        note.className = 'pv-note'
        note.textContent =
          'Showing the first ' + formatSize(head.bytes.length) + ' of ' + formatSize(size) + '.'
        box.append(note)
      }
      const pre = doc.createElement('pre')
      pre.className = 'pv-text'
      pre.textContent = text
      box.append(pre)
      return { node: box, mode: '', url: null }
    }
    if (size > MAX_PREVIEW_BYTES) return banner(MSG_TOO_LARGE, name, size)
    let bytes = head.bytes
    // A head shorter than HEAD_BYTES already holds the whole file (one that
    // shrank since the stat included).
    if (size > bytes.length && bytes.length >= HEAD_BYTES) {
      let whole: FileRead
      try {
        whole = await deps.transport.readFile(path, size)
      } catch (err) {
        if (seq === openSeq) deps.onError(err, 'read-file')
        return null
      }
      if (seq !== openSeq) return null
      bytes = whole.bytes
    }
    if (kind === 'archive') {
      let listing: ZipListing
      try {
        listing = listZip(bytes)
      } catch {
        return banner(MSG_UNSUPPORTED, name, size)
      }
      return { node: zipView(listing), mode: '', url: null }
    }
    const blobUrl = URL.createObjectURL(
      new Blob([bytes as Uint8Array<ArrayBuffer>], {
        type: kind === 'image' ? mime : kind === 'pdf' ? 'application/pdf' : '',
      })
    )
    if (kind === 'image') {
      const img = doc.createElement('img')
      img.className = 'pv-image'
      img.setAttribute('alt', '')
      img.setAttribute('src', blobUrl)
      // Decoded before it goes up: a picture the engine cannot draw (TIFF in a
      // `.png`, a broken file) becomes the banner instead of a broken-image box.
      let ok = true
      if (typeof img.decode === 'function') {
        try {
          await img.decode()
        } catch {
          ok = false
        }
      }
      if (seq !== openSeq) {
        URL.revokeObjectURL(blobUrl)
        return null
      }
      if (!ok) {
        URL.revokeObjectURL(blobUrl)
        return banner(MSG_UNSUPPORTED, name, size)
      }
      return {
        node: img,
        mode: '',
        url: blobUrl,
        arm: () => {
          const at = gen
          img.addEventListener('error', () => failLater(at, size))
        },
      }
    }
    if (kind === 'pdf') {
      const frame = doc.createElement('iframe')
      frame.className = 'pv-frame'
      frame.setAttribute('title', name)
      // Chromium's own viewer; the blob MUST be typed application/pdf or the
      // frame shows the raw source (measured).  No toolbar: no download, no
      // print, no annotate.
      frame.setAttribute('src', blobUrl + '#toolbar=0')
      return { node: frame, mode: 'pdf', url: blobUrl }
    }
    if (kind === 'audio') {
      const el = mediaElement('audio', blobUrl)
      return {
        node: el,
        mode: '',
        url: blobUrl,
        arm: () => {
          media = [el]
          const at = gen
          el.addEventListener('error', () => failLater(at, size))
        },
      }
    }
    // Video.  `#t=0.001` makes the first frame the poster (Obsidian's `xv`).
    // Never gated on `canPlayType`: it answers '' for mov/mkv that play.
    const video = mediaElement('video', blobUrl + '#t=0.001')
    return {
      node: video,
      mode: '',
      url: blobUrl,
      arm: () => {
        media = [video]
        const at = gen
        video.addEventListener('error', () => failLater(at, size))
        video.addEventListener('loadedmetadata', () => {
          if (at !== gen) return
          const v = video as HTMLVideoElement
          if (v.videoWidth !== 0 || v.videoHeight !== 0) return
          // A track with no picture (or one this engine cannot decode, like
          // HEVC on Linux) plays as audio rather than a black box: Obsidian's
          // `xv` swap, the same URL in an <audio>.
          const audio = mediaElement('audio', blobUrl)
          audio.addEventListener('error', () => failLater(at, size))
          releaseMedia(video)
          video.replaceWith(audio)
          media = [audio]
        })
      },
    }
  }

  function zipView(listing: ZipListing): HTMLElement {
    const box = doc.createElement('div')
    box.className = 'pv-zip'
    const headLine = doc.createElement('p')
    headLine.className = 'pv-zip-head'
    headLine.textContent =
      listing.count + (listing.count === 1 ? ' entry' : ' entries') + ' · ' + formatSize(listing.total)
    const list = doc.createElement('ol')
    list.className = 'pv-zip-list'
    for (const row of listing.rows) {
      const li = doc.createElement('li')
      li.className = 'pv-zip-row'
      const name = doc.createElement('span')
      name.className = 'pv-zip-name'
      name.textContent = row.name
      li.append(name)
      if (row.encrypted) {
        const lock = doc.createElement('span')
        lock.className = 'pv-zip-lock'
        lock.setAttribute('role', 'img')
        lock.setAttribute('aria-label', 'Encrypted')
        lock.setAttribute('title', 'Encrypted')
        lock.dataset['icon'] = 'lock'
        li.append(lock)
      }
      const size = doc.createElement('span')
      size.className = 'pv-zip-size'
      size.textContent = row.dir ? '' : formatSize(row.size)
      li.append(size)
      list.append(li)
    }
    const more = listing.count - listing.rows.length
    if (more > 0) {
      const li = doc.createElement('li')
      li.className = 'pv-zip-more'
      li.textContent = '… and ' + more.toLocaleString('en-US') + ' more'
      list.append(li)
    }
    box.append(headLine, list)
    paintIcons(box)
    return box
  }

  async function open(path: string): Promise<boolean> {
    const seq = ++openSeq
    if (loaded && current === path && !orphaned) {
      show()
      return true
    }
    let head: FileRead
    try {
      head = await deps.transport.readFile(path, HEAD_BYTES)
    } catch (err) {
      if (seq !== openSeq) return false
      deps.onError(err, 'read-file')
      return false
    }
    if (seq !== openSeq) return false
    const built = await build(path, head, seq)
    if (built === null || seq !== openSeq) {
      if (built?.url) URL.revokeObjectURL(built.url)
      return false
    }
    put(built, path)
    return true
  }

  function show(): void {
    if (!loaded) return
    root.hidden = false
    pane.classList.add('is-preview')
  }

  /** Also cancels an open in flight: one finishing later would put the
   *  preview back over whatever hid it. */
  function hide(): void {
    ++openSeq
    release()
    root.hidden = true
    pane.classList.remove('is-preview')
  }

  function close(): void {
    hide()
    current = null
    orphaned = false
  }

  return {
    open,
    cancelOpen: () => {
      ++openSeq
    },
    show,
    hide,
    close,
    reset: close,
    visible: () => !root.hidden,
    path: () => current,
    adoptPath: (path: string) => {
      current = path
      orphaned = false
      if (detail) detail.el.textContent = basename(path) + ' · ' + formatSize(detail.size)
    },
    lost: () => {
      orphaned = true
    },
    destroy: () => {
      close()
      root.remove()
    },
  }
}
