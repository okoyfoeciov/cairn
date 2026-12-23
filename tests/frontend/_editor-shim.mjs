// A HELPER, NOT A TEST — no `.test.` segment, so the glob does not run it.
//
// The stand-in for CodeMirror's `EditorView`, and only for that class.
//
// `src/editor.ts` constructs a real `EditorView`, which needs layout, `Range`,
// `MutationObserver` and `getComputedStyle`.  `_minidom.mjs` has none of those
// and jsdom is not in the dependency set (CONTRACT §6.3), so a real view cannot
// be mounted under plain node.  `viewShim` rewrites `@codemirror/view` to a
// module that re-exports the REAL one and replaces this one class.
//
// What that buys: the state machine under test is the SHIPPED code — the real
// extension set, timers, promise chain, `EditorState` and rope.  What it gives
// up is everything that needs pixels: the marker reveal's layout, widget DOM,
// scrollIntoView.  Those belong to the engine suites and the geometry probe.

import { join } from 'node:path'
import { ROOT } from './_bundle.mjs'

const VIEW_SHIM = `
  export * from '@codemirror/view__real'
  import { EditorView as RealEditorView } from '@codemirror/view__real'
  import { StateEffect } from '@codemirror/state'

  // Going to a place needs heights.  Here it only says that it was asked for.
  const goTo = StateEffect.define()
  globalThis.requestAnimationFrame ??= (fn) => setTimeout(fn, 0)

  export class EditorView {
    constructor(config) {
      this.state = config.state
      // A test that needs the view's own DOM listeners mounts with one.
      this.dom = config.parent?.viewDom ?? { classList: { add() {}, remove() {} } }
      this.contentDOM = this.dom
      this.scrollDOM = { scrollTop: 0, clientHeight: 600, addEventListener() {} }
      this.hasFocus = false
    }
    setState(state) { this.state = state }
    scrollSnapshot() { return goTo.of(this.scrollDOM.scrollTop) }
    lineBlockAtHeight() { return { from: 0, top: 0 } }
    lineBlockAt() { return { from: 0, top: 0 } }
    dispatch(...specs) {
      const startState = this.state
      const tr = startState.update(...(specs.length ? specs : [{}]))
      this.state = tr.state
      for (const e of tr.effects) if (e.is(goTo)) this.scrollDOM.scrollTop = e.value
      const update = {
        view: this,
        state: tr.state,
        startState,
        transactions: [tr],
        docChanged: tr.docChanged,
        selectionSet: tr.selection != null,
        viewportChanged: false,
      }
      for (const fn of tr.state.facet(RealEditorView.updateListener)) fn(update)
    }
    focus() { this.hasFocus = true }
    plugin() { return null }
    get visibleRanges() { return [{ from: 0, to: this.state.doc.length }] }
  }

  // The statics ARE the facets EXTENSIONS is built from.  Copy them all, rather
  // than naming five and silently losing the sixth when the set grows.
  for (const k of Object.getOwnPropertyNames(RealEditorView)) {
    if (k === 'prototype' || k === 'name' || k === 'length') continue
    Object.defineProperty(EditorView, k, Object.getOwnPropertyDescriptor(RealEditorView, k))
  }
`

/** The esbuild plugin: pass it to `buildBundle` or `importBundle`. */
export const viewShim = {
  name: 'view-shim',
  setup(build) {
    build.onResolve({ filter: /^@codemirror\/view$/ }, () => ({
      path: '@codemirror/view', namespace: 'view-shim',
    }))
    build.onLoad({ filter: /.*/, namespace: 'view-shim' }, () => ({
      contents: VIEW_SHIM, loader: 'ts', resolveDir: ROOT,
    }))
    // The real module, resolved on the file system so the shim can re-export it.
    build.onResolve({ filter: /^@codemirror\/view__real$/ }, () => ({
      path: join(ROOT, 'node_modules', '@codemirror', 'view', 'dist', 'index.js'),
    }))
  },
}

/** Safari on a Mac, whatever machine the test runs on: `@codemirror/view` picks
 *  its key names and its browser workarounds from `navigator`, and reads it while
 *  the module is evaluated — so call this BEFORE the import. */
export function installSafariNavigator() {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
        '(KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      vendor: 'Apple Computer, Inc.', platform: 'MacIntel', maxTouchPoints: 0,
    },
  })
}
