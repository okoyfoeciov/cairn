/**
 * src/reader-render.ts
 * Owner: 03.  Spec: CONTRACT.md §0.55 E108 — the EPUB reader's renderer.
 *
 * `epub.ts`'s inert tree in, chapter sections out, through an allow-list.
 * Scripts, forms, embedded frames, remote images and every URL scheme except
 * http(s)/mailto are dropped before a node reaches the document.  Text lands
 * through `createTextNode`; book markup is never a string (§6.1).
 */

import {
  attr,
  imageSize,
  localName,
  type EpubBook,
  type ImageSize,
  type XmlElement,
  type XmlNode,
} from './epub'

export interface LoadedImage {
  url: string
  width: number
  height: number
}

/** Where the renderer gets a picture: already loaded, or on its way. */
export interface BookImages {
  cached(path: string): LoadedImage | undefined
  load(path: string): Promise<LoadedImage | null>
}

/* The sanitising allow-list.  Anything not here is either unwrapped (its text
 * survives) or dropped whole (the dangerous set below). */
const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'blockquote', 'br', 'caption', 'cite', 'code',
  'col', 'colgroup', 'dd', 'del', 'div', 'dl', 'dt', 'em', 'figcaption',
  'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd',
  'li', 'mark', 'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp',
  'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'u', 'ul', 'var', 'wbr',
])

const DROP_TAGS = new Set([
  'applet', 'audio', 'base', 'button', 'canvas', 'embed', 'form', 'frame',
  'frameset', 'head', 'iframe', 'input', 'link', 'map', 'math', 'meta',
  'noembed', 'noframes', 'noscript', 'object', 'param', 'script', 'select',
  'source', 'style', 'svg', 'template', 'textarea', 'title', 'track', 'video',
])

/** The picture types a book may show.  SVG is a document, not a picture. */
export const RASTER = /^image\/(?:png|jpe?g|gif|webp)$/i

const SAFE_ID = /[^A-Za-z0-9_.:-]/g

interface RenderContext {
  doc: Document
  book: EpubBook
  images: BookImages
  chapter: number
  chapterHref: string
  ids: Map<string, string>
  usedIds: Set<string>
  /** An id that the book uses more than once -> the number of its last copy. */
  lastNumber: Map<string, number>
}

function isExternalUrl(href: string): boolean {
  const lower = href.trim().toLowerCase()
  return lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:')
}

function safeNumber(value: string, min: number, max: number): number | null {
  const n = Number.parseInt(value, 10)
  return Number.isFinite(n) && n >= min && n <= max ? n : null
}

/** The document id of a book id: per chapter, so two files cannot collide. */
function anchorId(chapter: number, raw: string): string {
  return 'ep-c' + chapter + '-' + raw.replace(SAFE_ID, '_').slice(0, 180)
}

function imageRef(node: XmlElement): string {
  return attr(node, 'src') || attr(node, 'href') || attr(node, 'xlink:href')
}

/** Every raster image the spine actually references, resolved to its archive
 *  path.  Preloaded before the first render so each `<img>` can be given its
 *  intrinsic width/height up front: an unreserved box has no height until the
 *  bytes arrive, and a find jump made in that window lands on coordinates the
 *  later load invalidates. */
export function imagePaths(book: EpubBook): string[] {
  const out = new Set<string>()
  const walk = (node: XmlNode, chapterHref: string): void => {
    if (node.kind !== 'element') return
    const tag = localName(node.name)
    if (tag === 'img' || tag === 'image') {
      const raw = imageRef(node)
      if (raw && !/^data:/i.test(raw)) {
        const hit = book.resolve(chapterHref, raw)
        if (hit.path && RASTER.test(book.mimeOf(hit.path))) {
          out.add(hit.path)
        }
      }
    }
    for (const child of node.children) walk(child, chapterHref)
  }
  for (const chapter of book.chapters) walk(chapter.body, chapter.href)
  return [...out]
}

function nameId(ctx: RenderContext, raw: string): string {
  const first = anchorId(ctx.chapter, raw)
  // An id is never given back, so every number up to the last one is still taken.
  // Counting from 1 each time freezes the page on a book with one id everywhere.
  let n = ctx.lastNumber.get(first) ?? 0
  let out: string
  do {
    n++
    out = n === 1 ? first : first + '-' + n
  } while (ctx.usedIds.has(out))
  ctx.lastNumber.set(first, n)
  ctx.usedIds.add(out)
  ctx.ids.set(raw, out)
  return out
}

function appendNode(ctx: RenderContext, node: XmlNode, parent: Node): void {
  if (node.kind === 'text') {
    parent.appendChild(ctx.doc.createTextNode(node.text))
    return
  }
  const tag = localName(node.name)
  // A cover/illustration SVG is common; keep the image it wraps, never the
  // SVG element itself (and never its scripts or foreignObject children).
  if (tag === 'svg') {
    const image = findImage(node)
    if (image) {
      const img = renderImage(ctx, image)
      if (img) parent.appendChild(img)
    }
    return
  }
  if (DROP_TAGS.has(tag)) return
  if (tag === 'image') {
    const img = renderImage(ctx, node)
    if (img) parent.appendChild(img)
    return
  }
  if (!ALLOWED_TAGS.has(tag)) {
    // The wrapper itself is dropped, but an id on it is a real link target
    // (footnotes often live on `<aside id=...>`).  Keep an empty marker.
    if (attr(node, 'id')) {
      const marker = ctx.doc.createElement('span')
      marker.setAttribute('id', nameId(ctx, attr(node, 'id')))
      parent.appendChild(marker)
    }
    for (const child of node.children) appendNode(ctx, child, parent)
    return
  }

  if (tag === 'a') {
    const anchor = ctx.doc.createElement('a')
    const href = attr(node, 'href').trim()
    const rawTarget = attr(node, 'name')
    let linked = false
    if (href.startsWith('#')) {
      const raw = href.slice(1)
      let decoded = raw
      try { decoded = decodeURIComponent(raw) } catch {}
      const target = ctx.ids.get(raw) ?? ctx.ids.get(decoded) ?? anchorId(ctx.chapter, decoded)
      anchor.setAttribute('href', '#' + target)
      anchor.setAttribute('data-ep-chapter', String(ctx.chapter))
      anchor.setAttribute('data-ep-target-id', target)
      linked = true
    } else if (isExternalUrl(href)) {
      anchor.setAttribute('href', href)
      anchor.setAttribute('data-ep-external', href)
      anchor.setAttribute('rel', 'noreferrer noopener')
      linked = true
    } else if (href) {
      const r = ctx.book.resolve(ctx.chapterHref, href)
      const target = ctx.book.chapterFor(r.path)
      if (target >= 0) {
        const frag = r.fragment ? anchorId(target, r.fragment) : ''
        const targetId = frag || 'ep-chapter-' + target
        anchor.setAttribute('href', '#' + targetId)
        anchor.setAttribute('data-ep-chapter', String(target))
        anchor.setAttribute('data-ep-target-id', targetId)
        linked = true
      }
    }
    if (linked) {
      copyCommon(ctx, node, anchor)
      if (attr(node, 'type').includes('noteref')) anchor.className = 'ep-noteref'
      for (const child of node.children) appendNode(ctx, child, anchor)
      parent.appendChild(anchor)
    } else if (rawTarget || attr(node, 'id')) {
      // An unlinked `<a name=...>`/`<a id=...>` is still a footnote target.
      const marker = ctx.doc.createElement('span')
      copyCommon(ctx, node, marker)
      for (const child of node.children) appendNode(ctx, child, marker)
      parent.appendChild(marker)
    } else {
      // A `javascript:` href or a target that is not in the spine keeps its
      // text but not the underline: a link that cannot act must not look
      // like one.
      for (const child of node.children) appendNode(ctx, child, parent)
    }
    return
  }

  if (tag === 'img') {
    const img = renderImage(ctx, node)
    if (img) parent.appendChild(img)
    return
  }

  const element = ctx.doc.createElement(tag)
  copyCommon(ctx, node, element)
  if (tag === 'ol') {
    const start = safeNumber(attr(node, 'start'), -1_000_000, 1_000_000)
    if (start !== null) element.setAttribute('start', String(start))
    if (node.attrs.has('reversed')) element.setAttribute('reversed', '')
  }
  if (tag === 'li') {
    const value = safeNumber(attr(node, 'value'), -1_000_000, 1_000_000)
    if (value !== null) element.setAttribute('value', String(value))
  }
  if (tag === 'td' || tag === 'th') {
    const span = safeNumber(attr(node, 'colspan'), 1, 1000)
    if (span !== null) element.setAttribute('colspan', String(span))
    const rows = safeNumber(attr(node, 'rowspan'), 1, 1000)
    if (rows !== null) element.setAttribute('rowspan', String(rows))
    const scope = attr(node, 'scope')
    if (scope === 'row' || scope === 'col' || scope === 'rowgroup' || scope === 'colgroup') {
      element.setAttribute('scope', scope)
    }
  }
  if (tag === 'br' || tag === 'hr' || tag === 'wbr' || tag === 'col') {
    parent.appendChild(element)
    return
  }
  for (const child of node.children) appendNode(ctx, child, element)
  parent.appendChild(element)
}

function copyCommon(ctx: RenderContext, node: XmlElement, element: HTMLElement): void {
  const id = attr(node, 'id') || (localName(node.name) === 'a' ? attr(node, 'name') : '')
  if (id) element.setAttribute('id', nameId(ctx, id))
  const title = attr(node, 'title')
  if (title) element.setAttribute('title', title)
  const lang = attr(node, 'lang') || attr(node, 'xml:lang')
  if (lang) element.setAttribute('lang', lang)
  const dir = attr(node, 'dir')
  if (dir === 'ltr' || dir === 'rtl') element.setAttribute('dir', dir)
}

function applyImageSize(img: HTMLImageElement, size: ImageSize | null): void {
  if (!size || size.width <= 0 || size.height <= 0) return
  img.setAttribute('width', String(size.width))
  img.setAttribute('height', String(size.height))
}

function dataUrlSize(raw: string): ImageSize | null {
  // Header parsing only; do not synchronously decode an arbitrarily large
  // inline image just to reserve its box.
  if (raw.length > 16 * 1024 * 1024) return null
  try {
    const comma = raw.indexOf(',')
    if (comma < 0) return null
    const binary = atob(raw.slice(comma + 1))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return imageSize(bytes)
  } catch {
    return null
  }
}

function renderImage(ctx: RenderContext, node: XmlElement): HTMLImageElement | null {
  const raw = imageRef(node)
  if (!raw) return null
  const img = ctx.doc.createElement('img')
  const alt = attr(node, 'alt')
  img.setAttribute('alt', alt)
  // No `loading="lazy"`: a deferred image has no intrinsic height until it
  // arrives, so a search jump could land on coordinates that the later load
  // invalidates.  The book is a local, already-in-memory file; eager images
  // keep scroll geometry honest.
  img.setAttribute('decoding', 'async')
  const title = attr(node, 'title')
  if (title) img.setAttribute('title', title)
  // Raster data URLs only.  `data:image/svg+xml` is a document, not a
  // picture, and an <img> must not become a second, unsanitised renderer.
  if (/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(raw)) {
    applyImageSize(img, dataUrlSize(raw))
    img.setAttribute('src', raw)
    return img
  }
  const r = ctx.book.resolve(ctx.chapterHref, raw)
  if (!r.path) return null
  // The reader has normally preloaded this one, so the box is reserved
  // synchronously; the promise path is for a resource outside the spine walk
  // (or one whose first load failed).
  const cached = ctx.images.cached(r.path)
  if (cached) {
    applyImageSize(img, cached)
    img.setAttribute('src', cached.url)
    return img
  }
  void ctx.images.load(r.path).then((loaded) => {
    if (!loaded || !img.parentNode) return
    applyImageSize(img, loaded)
    img.setAttribute('src', loaded.url)
  })
  return img
}

function findImage(node: XmlElement): XmlElement | null {
  if (localName(node.name) === 'image') return node
  for (const child of node.children) {
    if (child.kind === 'element') {
      const hit = findImage(child)
      if (hit) return hit
    }
  }
  return null
}

/** Every chapter as its own section, in spine order. */
export function renderChapters(doc: Document, book: EpubBook, images: BookImages): HTMLElement[] {
  return book.chapters.map((chapter) => {
    const section = doc.createElement('section')
    section.className = 'ep-chapter'
    section.setAttribute('id', 'ep-chapter-' + chapter.index)
    if (chapter.dir) section.setAttribute('dir', chapter.dir)
    if (chapter.lang) section.setAttribute('lang', chapter.lang)
    const ctx: RenderContext = {
      doc,
      book,
      images,
      chapter: chapter.index,
      chapterHref: chapter.href,
      ids: new Map<string, string>(),
      usedIds: new Set<string>(),
      lastNumber: new Map<string, number>(),
    }
    for (const child of chapter.body.children) appendNode(ctx, child, section)
    return section
  })
}
