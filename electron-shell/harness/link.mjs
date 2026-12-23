import { app } from 'electron'

/* S0.36 E83 -- the two link kinds, in the real engine.  Opens the first note
   and reports every rendered link span with the styles that decide whether it
   LOOKS like Obsidian's.  NO BACKTICKS IN HERE (S0.24.10). */
export function beforeLoad({ win }) {
  setTimeout(async () => {
    const out = await win.webContents.executeJavaScript(`
      (async () => {
        const row = document.querySelector('.tree-scroller .tr')
        if (row) {
          for (const type of ['mousedown', 'mouseup', 'click']) {
            row.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
          }
        }
        await new Promise((r) => setTimeout(r, 900))
        const content = document.querySelector('.cm-content')
        if (!content) return { error: 'no editor' }
        const dump = (el) => {
          const cs = getComputedStyle(el)
          return {
            cls: el.className, text: el.textContent,
            color: cs.color, decoration: cs.textDecorationLine,
            cursor: cs.cursor, wordBreak: cs.wordBreak,
          }
        }
        const links = Array.from(content.querySelectorAll('.nc-url, .nc-ilink')).map(dump)
        /* S0.38 E85 -- REAL CLICKS, and what they did.  A synthetic event is
           still the shipped handler's input: it carries the coordinates the
           handler reads, it bubbles to the contentDOM CM6 listens on, and
           nothing about the path is stubbed. */
        const errors = []
        const realError = console.error
        console.error = (...a) => { errors.push(a.map(String).join(' ')); realError(...a) }
        const clickAt = (el, mod) => {
          const r = el.getBoundingClientRect()
          el.dispatchEvent(new MouseEvent('click', {
            bubbles: true, cancelable: true, button: 0,
            clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
            ctrlKey: !!mod,
          }))
        }
        const find = (sel, text) => Array.from(content.querySelectorAll(sel))
          .find((e) => e.textContent.indexOf(text) >= 0) || null
        const settle = () => new Promise((r) => setTimeout(r, 400))

        /* (a) a PLAIN click on a bare url: Obsidian refuses one (the handler
               wants a .cm-underline, which a bare url never gets), so this
               must do nothing at all. */
        const plain = find('.nc-url', 'example.com/plain')
        if (plain) clickAt(plain, false)
        await settle()
        const afterPlain = errors.slice()

        /* (b) a MOD click on a url whose scheme the main process refuses.
               It exercises the WHOLE path -- handler, target, command 22,
               allowlist -- and launches nothing, which is why the fixture
               uses ftp: and not http:. */
        const refused = find('.nc-url', 'example.com/refused')
        if (refused) clickAt(refused, true)
        await settle()
        const afterRefused = errors.slice()

        /* (c) a plain click on a wikilink OPENS the note, so it goes last. */
        const wiki = find('.nc-ilink', 'target note')
        const textBefore = content.textContent.slice(0, 80)
        if (wiki) clickAt(wiki, false)
        await new Promise((r) => setTimeout(r, 1200))
        console.error = realError
        const clicks = {
          hadPlain: !!plain, hadRefused: !!refused, hadWiki: !!wiki,
          afterPlain, afterRefused,
          textBefore,
          textAfter: document.querySelector('.cm-content').textContent.slice(0, 80),
          tab: (document.querySelector('.tab-label') || {}).textContent || null,
        }
        /* The rendered text of the line holding the wikilink: the brackets
           must be GONE from what the reader sees, and still in the document. */
        const wikiLine = Array.from(content.querySelectorAll('.cm-line'))
          .filter((l) => l.querySelector('.nc-ilink')).map((l) => l.textContent)
        const urlLine = Array.from(content.querySelectorAll('.cm-line'))
          .filter((l) => l.querySelector('.nc-url'))
          .map((l) => ({ text: l.textContent.slice(0, 60), rects: l.getClientRects().length }))
        return {
          accent: getComputedStyle(document.body).getPropertyValue('--text-accent').trim(),
          linkColor: getComputedStyle(document.body).getPropertyValue('--link-color').trim(),
          count: links.length, links: links.slice(0, 8), wikiLine, urlLine: urlLine.slice(0, 3),
          clicks,
        }
      })()
    `).catch((e) => ({ error: String(e && e.message) }))
    console.log('LINK_PROBE ' + JSON.stringify(out))
    app.exit(0)
  }, 2500)
}
