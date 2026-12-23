import { app, clipboard } from 'electron'

/* S0.46 E94 -- the `totp` block in the real engine. Renders, copies through
   command 23, and adds an entry through the form.

   NO CODE AND NO COUNTDOWN TO SAMPLE since S0.46.6: the first version of this
   probe swept a live countdown for up to 34 seconds, and all of that is gone
   with the readout it was watching. NO BACKTICKS IN HERE (S0.24.10). */
export function beforeLoad({ win }) {
  // F60: the probe's receipt is the OS clipboard, which belonged to the
  // user. Snapshot it first and put it back after the read, error path
  // included — the test must not eat whatever was copied before it ran.
  const savedClipboard = (() => { try { return clipboard.readText() } catch { return null } })()
  setTimeout(async () => {
    const out = await win.webContents.executeJavaScript(`
      (async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
        const q = (s) => document.querySelector(s)
        const all = (s) => Array.from(document.querySelectorAll(s))
        const blk = q('.nc-totp')
        if (!blk) return { error: 'no .nc-totp widget', body: document.body.innerText.slice(0, 200) }

        const readRows = () => all('.nc-totp-row').map((r) => ({
          label: r.querySelector('.nc-totp-label')?.textContent ?? null,
          comment: r.querySelector('.nc-totp-comment') ? r.querySelector('.nc-totp-comment').textContent : null,
          copiedText: r.querySelector('.nc-totp-copied') ? r.querySelector('.nc-totp-copied').innerText : null,
          cursor: getComputedStyle(r).cursor,
          tip: r.title || null,
          bad: r.classList.contains('is-bad'),
          err: r.querySelector('.nc-totp-error')?.textContent ?? null,
        }))

        await sleep(800)
        const first = readRows()
        /* The two things that must NOT be on screen: the seed (the security
           claim) and any six-digit run (the ruling). */
        const text = document.body.innerText
        const seedOnScreen = /GEZDGNBVGY3TQOJQ|JBSWY3DPEHPK3PXP/.test(text)
        const codeOnScreen = /\\b\\d{3}\\s?\\d{3}\\b/.test(text)
        const paneText = blk.innerText

        /* Click-to-copy: the row is the control, so the probe clicks the
           label the way a user does — never a button, there is none. */
        const row = all('.nc-totp-row:not(.is-bad)')[0]
        const rowLabel = row ? row.querySelector('.nc-totp-label') : null
        const pillOf = (el) => el ? el.querySelector('.nc-totp-copied') : null
        const pillBefore = pillOf(row) ? pillOf(row).innerText : null
        if (rowLabel) rowLabel.click()
        await sleep(600)
        const pillAfter = pillOf(row) ? pillOf(row).innerText : null
        /* It must clear again, or the row is stuck saying Copied forever. */
        await sleep(1200)
        const pillSettled = pillOf(row) ? pillOf(row).innerText : null

        const add = q('.nc-totp-add')
        if (add) add.click()
        await sleep(200)
        const formShown = q('.nc-totp-form') ? !q('.nc-totp-form').hidden : null
        q('.nc-totp-seed').value = 'not!base32!'
        q('.nc-totp-save').click()
        await sleep(250)
        const refusedMsg = q('.nc-totp-msg') ? q('.nc-totp-msg').textContent : null
        const rowsAfterRefusal = all('.nc-totp-row').length
        q('.nc-totp-input').value = 'Added By Test'
        q('.nc-totp-seed').value = 'JBSWY3DPEHPK3PXP'
        q('.nc-totp-save').click()
        await sleep(700)
        const rowsAfterAdd = readRows()
        const docText = window.__CM_VIEW__ ? window.__CM_VIEW__.state.doc.toString() : null

        return {
          first, seedOnScreen, codeOnScreen, paneText,
          pillBefore, pillAfter, pillSettled,
          formShown, refusedMsg, rowsAfterRefusal, rowsAfterAdd, docText,
        }
      })()
    `).catch((e) => ({ error: String(e && e.message) }))
    /* THE RECEIPT FOR COMMAND 23, and it has to be read HERE: the renderer
       cannot read the clipboard back (that needs a permission it is never
       granted), so a probe that only checked the button said "Copied" would
       be checking the label and not the copy. */
    out.clipboard = clipboard.readText()
    try { if (savedClipboard !== null) clipboard.writeText(savedClipboard) } catch {}
    console.log('TOTP ' + JSON.stringify(out))
    app.exit(0)
  }, 2600)
}
