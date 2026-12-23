import { app } from 'electron'

/* S0.45 E91/E92 -- the pane with NO NOTE OPEN.  Reports what is actually on
   screen and whether the editor is an editable surface at all.  NO BACKTICKS
   IN HERE (S0.24.10). */
export function beforeLoad({ win }) {
  setTimeout(async () => {
    const out = await win.webContents.executeJavaScript(`
      (async () => {
        const ed = document.querySelector('.editor')
        const content = document.querySelector('.cm-content')
        if (content) content.focus()
        await new Promise((r) => setTimeout(r, 300))
        const vis = []
        const shown = (el) => {
          // A leaf's own display says nothing when an ancestor hides the
          // whole subtree (the Memoir page's hidden buttons read as
          // "visible" otherwise): walk up to the pane.
          for (let n = el; n && n !== ed; n = n.parentElement) {
            const cs = getComputedStyle(n)
            if (cs.display === 'none' || cs.visibility === 'hidden') return false
          }
          return true
        }
        for (const el of ed ? ed.querySelectorAll('*') : []) {
          const t = (el.textContent || '').trim()
          if (t && shown(el) && el.children.length === 0) {
            vis.push(el.className + ' :: ' + t.slice(0, 40))
          }
        }
        return {
          emptyStateEl: !!document.querySelector('.empty-state'),
          paneText: ed ? ed.innerText.trim() : null,
          visibleTextNodes: vis,
          contentEditable: content ? content.getAttribute('contenteditable') : null,
          caretColor: content ? getComputedStyle(content).caretColor : null,
          caretToken: content ? getComputedStyle(content).getPropertyValue('--caret-color').trim() : null,
          contentColor: content ? getComputedStyle(content).color : null,
          rootCaretToken: getComputedStyle(document.documentElement).getPropertyValue('--caret-color').trim(),
          focusIsContent: document.activeElement === content,
          tabHidden: document.querySelector('.tab') ? document.querySelector('.tab').hidden : null,
        }
      })()
    `).catch((e) => ({ error: String(e && e.message) }))
    console.log('EMPTY ' + JSON.stringify(out))
    app.exit(0)
  }, 2500)
}
