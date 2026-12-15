// Kinomend's optional desktop app for Windows and Linux: one window on the studio that runs on this computer.
// The installer adds Electron beside Kinomend when asked; open.sh and open.ps1 start it with --kinomend-url
// (--take-one-url from an opener made before the rename works too).
// The studio itself runs in the background either way, so closing this window stops nothing.

import { app, BrowserWindow, Menu, shell } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const arg = process.argv.find(a => /^--(kinomend|take-one)-url=/.test(a))
const URL_ = new URL(arg ? arg.slice(arg.indexOf('=') + 1) : 'http://127.0.0.1:3777')
// Only the studio on this computer is shown in the window; any other address opens in the browser.
if (!['127.0.0.1', 'localhost'].includes(URL_.hostname)) app.exit(1)

app.setName('Kinomend')
if (process.platform === 'win32') app.setAppUserModelId('Kinomend')
// The window's saved size and sign-ins from before version 1.1 stay where they were.
// (Asking Electron for userData creates the folder, so the new folder is checked by its path.)
const newUserData = path.join(app.getPath('appData'), 'Kinomend')
const oldUserData = path.join(app.getPath('appData'), 'Take One')
app.setPath('userData', !fs.existsSync(newUserData) && fs.existsSync(oldUserData) ? oldUserData : newUserData)
// One window: opening Kinomend again brings the open one forward.
if (!app.requestSingleInstanceLock()) app.exit(0)

const stateFile = () => path.join(app.getPath('userData'), 'window.json')
function savedBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(stateFile(), 'utf8'))
    if ([b.width, b.height].every(n => Number.isFinite(n) && n >= 400)) return b
  } catch { /* first start: the default size */ }
  return { width: 1360, height: 880 }
}

// The icon the installer made: beside Kinomend on Windows, in the icon theme on Linux (or under its old name).
const home = path.resolve(import.meta.dirname, '..', '..')
const icon = [
  ...['kinomend.ico', 'take-one.ico'].map(f => path.join(home, f)),
  ...['kinomend.png', 'take-one.png'].map(f =>
    path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'icons', 'hicolor', '512x512', 'apps', f)),
].find(f => fs.existsSync(f))

let win = null
function open() {
  const b = savedBounds()
  win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height, minWidth: 360, minHeight: 480,
    title: 'Kinomend', backgroundColor: '#111112', autoHideMenuBar: true, show: false,
    icon,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  })
  if (b.maximized) win.maximize()
  win.once('ready-to-show', () => win.show())
  win.on('close', () => {
    try { fs.writeFileSync(stateFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() })) }
    catch (e) { console.warn('[kinomend] the window size wasn’t saved:', e.message) }
  })

  const inside = url => { try { return new URL(url).origin === URL_.origin } catch { return false } }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!inside(url) && /^https?:/.test(url)) shell.openExternal(url)
    return { action: inside(url) ? 'allow' : 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (inside(url)) return
    e.preventDefault()
    if (/^https?:/.test(url)) shell.openExternal(url)
  })
  // The studio starts at sign-in; if it isn't answering yet, try again for a minute before showing the error page.
  let tries = 0
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (!isMain || code === -3 /* aborted by a newer load */) return
    if (tries++ < 30) setTimeout(() => win && !win.isDestroyed() && win.loadURL(url), 2000)
  })
  win.webContents.on('did-finish-load', () => { tries = 0 })
  win.loadURL(URL_.href)
  win.on('closed', () => { win = null })
}

app.on('second-instance', () => {
  if (!win) return open()
  if (win.isMinimized()) win.restore()
  win.focus()
})
app.whenReady().then(() => {
  // Copy, paste, undo and zoom keep working with the menu bar hidden.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]))
  open()
})
app.on('window-all-closed', () => app.quit())
