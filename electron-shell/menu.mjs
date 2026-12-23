/**
 * electron-shell/menu.mjs -- the application menu, as data.
 *
 * No `electron` import, so tests/frontend/shell-syntax.test.mjs reads the menu
 * of both systems under plain node.
 */

/**
 * F27: Electron installs a default application menu — File>Quit, View>Reload,
 * Force Reload, Toggle DevTools, Window>Close — and its accelerators stay live
 * on the frameless window. Neither the renderer's keydown (N/1/2/S/Shift+F/O
 * only) nor CodeMirror consumes Mod-R, so Ctrl/Cmd+R called webContents.reload
 * with no unload guard, bypassing §1.6 for every buffer no flush can save
 * (conflicted/detached notes, the journal beat). The explicit menu below has
 * NO reload/forceReload roles. Belt and braces: app-main.mjs's
 * `before-input-event` swallows the keystroke even if a future menu rebuild
 * reintroduces it.
 */
export function menuTemplate(platform) {
  const editSubmenu = [
    { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
    { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'delete' },
    { role: 'selectAll' },
  ]
  const viewSubmenu = [
    { role: 'toggleDevTools' }, { type: 'separator' },
    { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
    { type: 'separator' }, { role: 'togglefullscreen' },
  ]
  return platform === 'darwin'
    ? [
        { label: 'Cairn', submenu: [
          { role: 'about' }, { type: 'separator' },
          { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
          { type: 'separator' }, { role: 'quit' },
        ] },
        { label: 'File', submenu: [{ role: 'close' }] },
        { label: 'Edit', submenu: editSubmenu },
        { label: 'View', submenu: viewSubmenu },
        { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }] },
      ]
    : [
        { label: 'File', submenu: [{ role: 'quit' }] },
        { label: 'Edit', submenu: editSubmenu },
        { label: 'View', submenu: viewSubmenu },
        { label: 'Window', submenu: [{ role: 'close' }] },
      ]
}
