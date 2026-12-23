import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const consoleLines = []

export function beforeLoad({ win }) {
  win.webContents.on('console-message', (...a) => {
    // Electron 39 passes (event, level, message, ...) or an event object;
    // normalise so a harness run records whichever shape arrives.
    const msg = typeof a[2] === 'string' ? a[2] : (a[0] && a[0].message) || String(a[2])
    consoleLines.push(msg)
  })
}

// Harness hook, the same shape as the Tauri build's CAIRN_PIXELTEST_GEOM:
// inert unless asked for, and it reports rather than asserting.
export async function afterLoad({ win }) {
  await new Promise((r) => setTimeout(r, 1200))
  const probe = await win.webContents.executeJavaScript(`
    (() => {
      const rows = document.querySelectorAll('.tree-scroller .tr')
      const scroller = document.querySelector('.tree-scroller')
      const cm = document.querySelector('.cm-editor')
      return {
        treeScrollerPresent: !!scroller,
        scrollerClientHeight: scroller ? scroller.clientHeight : null,
        scrollerScrollHeight: scroller ? scroller.scrollHeight : null,
        sizerHeight: document.querySelector('.tree-scroller .sz')?.style?.height ?? null,
        treeRowCount: rows.length,
        treeRowNames: [...rows].slice(0, 12).map(r => r.textContent.trim()),
        codeMirrorMounted: !!cm,
        editorText: document.querySelector('.cm-content')?.textContent?.slice(0, 60) ?? null,
        vaultName: document.querySelector('.vault-name')?.textContent ?? null,
        // §0.7 E9. Reported because the width was silently NEVER INJECTED on
        // this shell until step 10, and the test that was supposed to notice
        // was reading the Tauri source instead of this one.
        sidebarW: getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w').trim(),
        sidebarWGlobal: window.__CAIRN_SIDEBAR_W__ ?? null,
        bodyChildCount: document.body.children.length,
      }
    })()
  `).catch((e) => ({ probeError: String(e) }))

  console.log('BOOT_PROBE ' + JSON.stringify(probe))
  console.log('BOOT_CONSOLE ' + JSON.stringify(consoleLines.slice(0, 25)))

  // Step 4's remaining two criteria: "types, autosaves". Drives the REAL UI
  // -- a click on a real tree row, a real contenteditable insertion -- and
  // then checks the bytes on disk, because an editor that shows the edit but
  // never writes it is exactly the failure this has to catch.
  if (process.env.CAIRN_TYPE_PROBE === '1') {
    const opened = await win.webContents.executeJavaScript(`
      (async () => {
        const sleep = (ms) => new Promise(r => setTimeout(r, ms))
        const row = [...document.querySelectorAll('.tree-scroller .tr')]
          .find(r => r.textContent.trim() === 'Welcome')
        if (!row) return { error: 'no Welcome row' }
        row.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        for (let i = 0; i < 40 && !document.querySelector('.cm-content')?.textContent; i++) {
          await sleep(50)
        }
        const content = document.querySelector('.cm-content')
        return { loadedText: content?.textContent?.slice(0, 40) ?? null }
      })()
    `)
    console.log('TYPE_PROBE_OPEN ' + JSON.stringify(opened))

    const typed = await win.webContents.executeJavaScript(`
      (async () => {
        const sleep = (ms) => new Promise(r => setTimeout(r, ms))
        const content = document.querySelector('.cm-content')
        if (!content) return { error: 'no .cm-content' }
        content.focus()
        const sel = window.getSelection()
        const range = document.createRange()
        range.selectNodeContents(content)
        range.collapse(false)          // caret to end of document
        sel.removeAllRanges(); sel.addRange(range)
        document.execCommand('insertText', false, '\\nTYPED_BY_PROBE\\n')
        await sleep(100)
        return { textAfter: content.textContent.slice(-40) }
      })()
    `)
    console.log('TYPE_PROBE_TYPED ' + JSON.stringify(typed))

    // IDLE_MS is 800 (src/editor.ts:137); wait past it, then read the disk.
    await new Promise((r) => setTimeout(r, 2000))
    const notePath = join(process.env.CAIRN_VAULT, 'Welcome.md')
    let onDisk = null
    try {
      onDisk = readFileSync(notePath, 'utf8')
    } catch (e) {
      onDisk = 'READ FAILED: ' + e.message
    }
    console.log(
      'TYPE_PROBE_DISK ' +
        JSON.stringify({
          containsTypedText: onDisk.includes('TYPED_BY_PROBE'),
          bytes: Buffer.byteLength(onDisk, 'utf8'),
          tail: onDisk.slice(-40),
        })
    )
  }

  app.quit()
}
