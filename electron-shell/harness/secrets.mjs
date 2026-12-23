import { app, clipboard } from 'electron'

/* The secret file in the real engine: viewer takeover, masking, copy
   through command 23, add of both kinds, delete.  NO BACKTICKS IN HERE. */
export function beforeLoad({ win }) {
  // F60: see the TOTP probe above — same snapshot, same restore.
  const savedClipboard = (() => { try { return clipboard.readText() } catch { return null } })()
  setTimeout(async () => {
    const out = await win.webContents.executeJavaScript(`
      (async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
        const q = (s) => document.querySelector(s)
        const all = (s) => Array.from(document.querySelectorAll(s))
        await sleep(800)
        const root = q('.nc-secrets')
        if (!root) return { error: 'no .nc-secrets viewer', body: document.body.innerText.slice(0, 200) }
        const ed = q('#ed')
        const edHidden = ed ? getComputedStyle(ed).display === 'none' : null
        /* PRESENCE IS NOT VISIBILITY: the viewer once rendered fully below
           the fold (an emptied host still spans full height), probed
           present by every check, and painted nothing.  So the rect is the
           assertion — it must sit inside the window with real height. */
        const rect = root.getBoundingClientRect()
        const sections = all('.nc-secrets-section').length
        /* The tree row for this file carries the secret mark (command 25).
           Rows show the stem, so match on that. */
        const treeRow = all('.tree-scroller .tr').find((r) => r.textContent === 'vault-secrets')
        const treeSecret = treeRow ? treeRow.classList.contains('is-secret') : null
        const treeInk = treeRow ? getComputedStyle(treeRow).color : null
        const readRows = (idx) => {
          const sec = all('.nc-secrets-section')[idx]
          if (!sec) return null
          return Array.from(sec.querySelectorAll('.nc-secrets-row')).map((r) => ({
            label: r.querySelector('.nc-secrets-label') ? r.querySelector('.nc-secrets-label').textContent : null,
            comment: r.querySelector('.nc-secrets-comment') ? r.querySelector('.nc-secrets-comment').textContent : null,
            copiedText: r.querySelector('.nc-secrets-copied') ? r.querySelector('.nc-secrets-copied').innerText : null,
            cursor: getComputedStyle(r).cursor,
            role: r.getAttribute('role'),
            tip: r.title || null,
            value: r.querySelector('.nc-secrets-value') ? r.querySelector('.nc-secrets-value').textContent : null,
            show: r.querySelector('.nc-secrets-show') ? r.querySelector('.nc-secrets-show').textContent : null,
            edit: r.querySelector('.nc-secrets-edit') ? r.querySelector('.nc-secrets-edit').textContent : null,
            bad: r.classList.contains('is-bad'),
            err: r.querySelector('.nc-secrets-error') ? r.querySelector('.nc-secrets-error').textContent : null,
          }))
        }
        const totpFirst = readRows(0)
        const secretFirst = readRows(1)
        /* The three things that must NOT be on screen. */
        const text = document.body.innerText
        const seedOnScreen = /GEZDGNBVGY3TQOJQ/.test(text)
        const secretOnScreen = /sk-test-TESTONLY456/.test(text)
        const codeOnScreen = /\\b\\d{3}\\s?\\d{3}\\b/.test(text)

        /* TOTP copy by clicking the row itself: the pill must confirm (the
           code receipt is the secret row's exact clipboard match below;
           this proves totpCode ran in the viewer without throwing). */
        const totpRow = all('.nc-secrets-section')[0].querySelector('.nc-secrets-row')
        const totpLabel = totpRow ? totpRow.querySelector('.nc-secrets-label') : null
        if (totpLabel) totpLabel.click()
        await sleep(600)
        const totpCopyLabel = totpRow && totpRow.querySelector('.nc-secrets-copied') ?
          totpRow.querySelector('.nc-secrets-copied').innerText : null

        /* Show toggle: masked, then the secret, then masked again. */
        const firstSecretRow = all('.nc-secrets-section')[1].querySelector('.nc-secrets-row')
        const showBtn = firstSecretRow ? firstSecretRow.querySelector('.nc-secrets-show') : null
        const maskedBefore = firstSecretRow ? firstSecretRow.querySelector('.nc-secrets-value').textContent : null
        if (showBtn) showBtn.click()
        await sleep(200)
        const shownValue = firstSecretRow ? firstSecretRow.querySelector('.nc-secrets-value').textContent : null
        const showLabel = showBtn ? showBtn.textContent : null
        if (showBtn) showBtn.click()
        await sleep(200)
        const maskedAfter = firstSecretRow ? firstSecretRow.querySelector('.nc-secrets-value').textContent : null

        /* Secret copy by clicking the row, while masked again: the copy
           reads the MODEL, not the mask.  This is the LAST copy, so the
           main-process clipboard read below is its receipt. */
        const secretLabel = firstSecretRow ? firstSecretRow.querySelector('.nc-secrets-label') : null
        if (secretLabel) secretLabel.click()
        await sleep(500)
        const secretCopyLabel = firstSecretRow && firstSecretRow.querySelector('.nc-secrets-copied') ?
          firstSecretRow.querySelector('.nc-secrets-copied').innerText : null

        /* TOTP add: refusal first, then a valid entry with a comment. The
           queries stay INSIDE the Add form: every row carries a hidden edit
           form with the same input classes. */
        const totpSec = all('.nc-secrets-section')[0]
        const totpAdd = totpSec.querySelector('.nc-secrets-add')
        if (totpAdd) totpAdd.click()
        await sleep(200)
        const totpAddForm = totpSec.querySelector('.nc-secrets-form:not(.nc-secrets-editform)')
        const totpFormShown = totpAddForm ? !totpAddForm.hidden : null
        const totpInputs = totpAddForm.querySelectorAll('.nc-secrets-input')
        totpInputs[2].value = 'not!base32!'
        totpAddForm.querySelector('.nc-secrets-save').click()
        await sleep(250)
        const totpRefused = totpAddForm.querySelector('.nc-secrets-msg').textContent
        const totpRowsAfterRefusal = readRows(0).length
        totpInputs[0].value = 'Added By Test'
        totpInputs[1].value = 'added comment'
        totpInputs[2].value = 'JBSWY3DPEHPK3PXP'
        totpAddForm.querySelector('.nc-secrets-save').click()
        await sleep(700)
        const totpAfterAdd = readRows(0)

        /* Secret-text add: refusal (no label), then a two-line entry with
           a comment — scoped to the Add form for the same reason. */
        const secSec = all('.nc-secrets-section')[1]
        const secAdd = secSec.querySelector('.nc-secrets-add')
        if (secAdd) secAdd.click()
        await sleep(200)
        const secAddForm = secSec.querySelector('.nc-secrets-form:not(.nc-secrets-editform)')
        const secInputs = secAddForm.querySelectorAll('.nc-secrets-input')
        secInputs[2].value = 'label-less value'
        secAddForm.querySelector('.nc-secrets-save').click()
        await sleep(250)
        const secRefused = secAddForm.querySelector('.nc-secrets-msg').textContent
        secInputs[0].value = 'Probe Added'
        secInputs[1].value = 'probe comment'
        secInputs[2].value = 'probe-value-1' + String.fromCharCode(10) + 'probe-value-2'
        secAddForm.querySelector('.nc-secrets-save').click()
        await sleep(700)
        const secretAfterAdd = readRows(1)

        /* Rows go stale on every render, so each leg below re-queries by
           label, and each form by visibility. */
        const findRow = (idx, label) => Array.from(all('.nc-secrets-section')[idx].querySelectorAll('.nc-secrets-row')).find((r) => {
          const lab = r.querySelector('.nc-secrets-label')
          return lab && lab.textContent === label
        })
        const visibleForm = (idx) => Array.from(all('.nc-secrets-section')[idx].querySelectorAll('.nc-secrets-editform')).find((f) => !f.hidden)

        /* Edit the secret entry just added: label, comment and secret. */
        let secretEditOpened = false
        const addedSec = findRow(1, 'Probe Added')
        if (addedSec) {
          addedSec.querySelector('.nc-secrets-edit').click()
          await sleep(300)
          const f = visibleForm(1)
          if (f) {
            secretEditOpened = true
            const inputs = f.querySelectorAll('.nc-secrets-input')
            inputs[0].value = 'Probe Edited'
            inputs[1].value = 'edited comment'
            inputs[2].value = 'edited-value-1' + String.fromCharCode(10) + 'edited-value-2'
            f.querySelector('.nc-secrets-save').click()
          }
        }
        await sleep(700)
        const secretAfterEdit = readRows(1)
        const docAfterSecretEdit = window.__CM_VIEW__ ? window.__CM_VIEW__.state.doc.toString() : null

        /* Edit the TOTP entry just added: rename, keep the seed. */
        let totpEditOpened = false
        const addedTotp = findRow(0, 'Added By Test')
        if (addedTotp) {
          addedTotp.querySelector('.nc-secrets-edit').click()
          await sleep(300)
          const f = visibleForm(0)
          if (f) {
            totpEditOpened = true
            const inputs = f.querySelectorAll('.nc-secrets-input')
            inputs[0].value = 'Added Edited'
            inputs[1].value = 'edited totp comment'
            f.querySelector('.nc-secrets-save').click()
          }
        }
        await sleep(700)
        const totpAfterEdit = readRows(0)
        const docAfterTotpEdit = window.__CM_VIEW__ ? window.__CM_VIEW__.state.doc.toString() : null

        /* Delete the entry just edited, found by its NEW label.  Delete ASKS
           FIRST: cancel keeps, a second Delete plus the modal's Delete
           removes. */
        const editedRows = all('.nc-secrets-section')[1].querySelectorAll('.nc-secrets-row')
        let editedRow = null
        for (const r of editedRows) {
          const lab = r.querySelector('.nc-secrets-label')
          if (lab && lab.textContent === 'Probe Edited') editedRow = r
        }
        let deleted = false
        let modalTitle = null
        let rowsAfterCancel = null
        if (editedRow) {
          editedRow.querySelector('.nc-secrets-delete').click()
          await sleep(300)
          const modal = q('.nc-modal')
          modalTitle = modal ? modal.querySelector('.nc-modal-title').textContent : null
          const cancelBtn = modal ? modal.querySelector('.nc-modal-btn[data-id="cancel"]') : null
          if (cancelBtn) cancelBtn.click()
          await sleep(300)
          rowsAfterCancel = readRows(1).length
          editedRow.querySelector('.nc-secrets-delete').click()
          await sleep(300)
          const modal2 = q('.nc-modal')
          const delBtn = modal2 ? modal2.querySelector('.nc-modal-btn[data-id="delete"]') : null
          if (delBtn) { delBtn.click(); deleted = true }
        }
        await sleep(700)
        const secretAfterDelete = readRows(1)
        const docText = window.__CM_VIEW__ ? window.__CM_VIEW__.state.doc.toString() : null

        /* Let the §7.2 autosave flush so the test can read the file. */
        await sleep(2000)
        return {
          edHidden, sections, treeSecret, treeInk, totpFirst, secretFirst,
          rectTop: rect.top, rectHeight: rect.height, rectBottom: rect.bottom,
          winH: window.innerHeight,
          seedOnScreen, secretOnScreen, codeOnScreen,
          totpCopyLabel, maskedBefore, shownValue, showLabel, maskedAfter,
          secretCopyLabel, totpFormShown, totpRefused, totpRowsAfterRefusal,
          totpAfterAdd, secRefused, secretAfterAdd, secretEditOpened, secretAfterEdit,
          docAfterSecretEdit,             totpEditOpened, totpAfterEdit, docAfterTotpEdit,
          deleted, secretAfterDelete,
          modalTitle, rowsAfterCancel, docText,
        }
      })()
    `).catch((e) => ({ error: String(e && e.message) }))
    out.clipboard = clipboard.readText()
    try { if (savedClipboard !== null) clipboard.writeText(savedClipboard) } catch {}
    console.log('SECRETS ' + JSON.stringify(out))
    app.exit(0)
  }, 2600)
}
