import { app } from 'electron'

 /* The fixed Memoir tab (user feature, 2026-09-15; a journal PAGE since
    2026-09-17, not a note in the editor): second tab, no close button,
    vault-root Memoir.md shown ONLY there, inside the page's own textarea.
    The probe clicks both tabs with real MouseEvents and samples the strip,
    the pane takeover and the painted tree rows at each stop.  What the DOM
    shim cannot prove and this can: the lazy create reaching disk, the
    switch reaching the real page (vault read/create through the real
    addon, the #ed HOST hidden, the page's textarea mounted), the tree
    hiding the file in the REAL virtualiser, and coming back to the note.
    NO BACKTICKS IN HERE (S0.24.10). */
export function beforeLoad({ win }) {
  setTimeout(async () => {
    const out = await win.webContents.executeJavaScript(`
      (async () => {
        function tabState() {
          var note = document.querySelector('.tab-strip .tab:not([data-tab="memoir"])');
          var memoir = document.querySelector('.tab-strip [data-tab="memoir"]');
          var rows = Array.prototype.slice.call(document.querySelectorAll('.tree-scroller .tr')).filter(function (r) { return !r.hidden; }).map(function (r) { return (r.textContent || '').trim(); });
          var title = document.querySelector('.nc-title');
          // The hover-pill inset: the inner's left edge minus the slot's.  3px
          // per side is what separates a hovered pill from the active tab.
          function insetL(tab) {
            if (!tab) return null;
            var inner = tab.querySelector('.tab-inner');
            if (!inner) return null;
            return +(inner.getBoundingClientRect().left - tab.getBoundingClientRect().left).toFixed(2);
          }
          return {
            tabs: document.querySelectorAll('.tab-strip .tab').length,
            noteHidden: note ? note.hidden : null,
            memoirHidden: memoir ? memoir.hidden : null,
            noteActive: note ? note.classList.contains('is-active') : null,
            memoirActive: memoir ? memoir.classList.contains('is-active') : null,
            noteLabel: note && note.querySelector('.tab-label') ? note.querySelector('.tab-label').textContent : null,
            memoirLabel: memoir && memoir.querySelector('.tab-label') ? memoir.querySelector('.tab-label').textContent : null,
            title: title ? title.textContent : null,
            // THE TAKEOVER, AS RENDERED.  memoirVisible is the page's own
            // host; edHidden reads the COMPUTED display because the rule
            // hides the #ed host (an emptied-but-visible #ed keeps its
            // height and pushes the page below the fold — presence is not
            // visibility).  mmEditor is the page's textarea.
            memoirVisible: (function () { var m = document.getElementById('memoir'); return m ? !m.hidden : null; })(),
            edHidden: (function () { var e = document.getElementById('ed'); return e ? getComputedStyle(e).display === 'none' : null; })(),
            mmEditor: !!document.getElementById('mm-editor'),
            // FOCUS + SIZE (user rulings, 2026-09-17): selecting the tab
            // must land the caret in the text, and the verbs wear the tab
            // label's 13px.
            mmFocused: (function () { var e = document.getElementById('mm-editor'); return e ? document.activeElement === e : null; })(),
            checkFont: (function () { var b = document.getElementById('mm-checkBtn'); return b ? getComputedStyle(b).fontSize : null; })(),
            // THE NOTE ALIGNMENT, AS RENDERED: the journal frame's left
            // padding against the live editor scroller's own.
            mmFramePadL: (function () { var f = document.querySelector('.mm-frame'); return f ? getComputedStyle(f).paddingLeft : null; })(),
            cmPadL: (function () { var s = document.querySelector('.cm-scroller'); return s ? getComputedStyle(s).paddingLeft : null; })(),
            // THE CAIRN TYPE, AS RENDERED: the journal textarea wears the
            // note's own face and size — sans, 16px.
            mmFont: (function () { var e = document.getElementById('mm-editor'); return e ? getComputedStyle(e).fontFamily : null; })(),
            mmSize: (function () { var e = document.getElementById('mm-editor'); return e ? getComputedStyle(e).fontSize : null; })(),
            noteInsetL: insetL(note),
            memoirInsetL: insetL(memoir),
            // The pill radius, COMPUTED (E53's shape: right, present and
            // outranked fails silently) — 4px off macOS, 8px on it.
            pillRadius: memoir && memoir.querySelector('.tab-inner')
              ? getComputedStyle(memoir.querySelector('.tab-inner')).borderTopLeftRadius
              : null,
            os: document.documentElement.getAttribute('data-os'),
            treeRows: rows
          };
        }
        function click(el) {
          var types = ['mousedown', 'mouseup', 'click'];
          for (var k = 0; k < types.length; k++) {
            el.dispatchEvent(new MouseEvent(types[k], { bubbles: true, cancelable: true, button: 0 }));
          }
        }
         function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
         var memoir = document.querySelector('.tab-strip [data-tab="memoir"]');
         var note = document.querySelector('.tab-strip .tab:not([data-tab="memoir"])');
         if (!memoir || !note) return { error: 'memoir tab missing from the strip' };
         var wantLive = ${process.env.CAIRN_MEMOIR_LIVE === '1' ? 'true' : 'false'};
         var before = tabState();
         click(memoir);
         await wait(1000);
         // Focus lands after the async entry load, not the click — poll for
         // the caret rather than sampling a race.
         var ft0 = Date.now();
         while (Date.now() - ft0 < 5000) {
           var ae = document.activeElement;
           if (ae && ae.id === 'mm-editor') break;
           await wait(200);
         }
         var onMemoir = tabState();
          // THE LIVE LEG (gated: it bills one Cerebras turn).  Type a sentence
         // with a known error, wait for the autosaved status, run Check,
         // and read back the issue cards — the whole renderer-to-localhost
         // path, plus the vault write proved from disk by the test.
         var live = null;
         if (wantLive) {
           var mmed = document.getElementById('mm-editor');
           if (!mmed) { live = { error: 'no mm-editor' }; }
           else {
             mmed.focus();
             mmed.value = 'Yesterday I go to office at morning.';
             mmed.dispatchEvent(new Event('input', { bubbles: true }));
             var t0 = Date.now();
             var saved = false;
             while (Date.now() - t0 < 15000) {
               await wait(500);
               var st = document.getElementById('mm-status');
               if (st && st.textContent.indexOf('Saved') === 0) { saved = true; break; }
             }
             var checkBtn = document.getElementById('mm-checkBtn');
             if (checkBtn) click(checkBtn);
             var issues = -1;
             var reason = null;
             var spin = null;
             var sawSpinner = false;
             t0 = Date.now();
             while (Date.now() - t0 < 120000) {
               await wait(1000);
               // The fourth rule-5 exemption, as rendered: the panel ink
               // ring must carry a RUNNING animation, not the blanket
               // ban's none.  (The toolbar button carries no spinner any
               // more — user ruling 2026-09-18.)
               if (spin === null) {
                 var sp = document.querySelector('#memoir .mm-ink-ring');
                 if (sp) spin = getComputedStyle(sp).animationName || '';
               }
               if (document.querySelector('#mm-checkBtn .mm-spinner')) sawSpinner = true;
               var cards = document.querySelectorAll('#mm-checkPanel .mm-issue');
               if (cards.length > 0) {
                 issues = cards.length;
                 var r0 = cards[0].querySelector('.mm-issue-reason');
                 reason = r0 ? r0.textContent : null;
                 break;
               }
               var empty = document.querySelector('#mm-checkPanel .mm-empty');
               if (empty && (empty.textContent.indexOf('Could not') === 0 || empty.textContent.indexOf('Check failed') === 0)) {
                 issues = 0;
                 reason = empty.textContent;
                 break;
               }
             }
             live = { saved: saved, issues: issues, reason: reason, spin: spin, sawSpinner: sawSpinner };
           }
         }
         // THE TREE LEG (reported 2026-09-17): selecting a row from inside
         // the page must leave it for the note viewer — not just the note
         // tab.  Every route funnels through openNoteAt, so this samples
         // the same takeover fields after a real row click.
         var treeNote = null;
         var allRows = Array.prototype.slice.call(document.querySelectorAll('.tree-scroller .tr'));
         var memoryRow = null;
         for (var k = 0; k < allRows.length; k++) {
           if ((allRows[k].textContent || '').trim() === 'Memory') { memoryRow = allRows[k]; break; }
         }
         if (memoryRow) {
           click(memoryRow);
           await wait(1000);
           treeNote = tabState();
         }
         click(note);
         await wait(1000);
         var backOnNote = tabState();
         return { before: before, onMemoir: onMemoir, live: live, treeNote: treeNote, backOnNote: backOnNote };
      })()
    `).catch((e) => ({ error: String(e && e.message) }))
    console.log('MEMOIR ' + JSON.stringify(out))
    app.exit(0)
  }, 3000)
}
