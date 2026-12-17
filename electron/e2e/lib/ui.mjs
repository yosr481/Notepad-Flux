// UI + main-process helpers for the packaged app.
import { sleep, waitFor } from './harness.mjs'

export const tabsInfo = (win) => win.evaluate(() =>
    [...document.querySelectorAll('[class*=tabsList] > div')].map(t => ({
        title: t.querySelector('[class*=tabTitle]')?.innerText.trim(),
        active: /_activeTab_/.test(t.className),
        dirty: !!t.querySelector('[class*=dirtyIndicator]'),
        missing: !!t.querySelector('[data-testid=tab-file-missing]'),
        w: Math.round(t.getBoundingClientRect().width),
    })))
export const activeTitle = async (win) => (await tabsInfo(win)).find(t => t.active)?.title
export const status = (win) => win.evaluate(() => [...document.querySelector('[class*=statusBar]').children].map(c => c.innerText.trim()))
export const editorText = (win) => win.evaluate(() => document.querySelector('.cm-content')?.innerText ?? '')
export const toastText = (win) => win.evaluate(() => [...document.querySelectorAll('[class*=toast]')].map(t => t.innerText).join(' | '))
export const waitToast = async (win, re, timeout = 6000) => {
    let last = ''
    try { return await waitFor(async () => { const t = await toastText(win); if (t.trim()) last = t; return re.test(t) ? t : false }, { timeout, what: `toast ${re}` }) }
    catch (e) { throw new Error(`${e.message} (toast text seen: ${JSON.stringify(last)})`) }
}

export const dialogText = (win) => win.evaluate(() => document.querySelector('[role=dialog]')?.innerText ?? null).catch(() => null)
export const focusEditor = async (win) => {
    try { await win.locator(".cm-content").click({ timeout: 5000 }) }
    catch (e) { throw new Error(`${String(e.message).split('\n')[0]} (open dialog: ${JSON.stringify(await dialogText(win))})`) }
    await win.keyboard.press("Control+End")
}
export const typeAtEnd = async (win, text) => { await focusEditor(win); await win.keyboard.type(text) }

// Open through the real Ctrl+O -> IPC read-file path with the native dialog stubbed.
export async function openViaDialog(app, win, path) {
    // records how main called the native dialog (parent window, filters, default folder) for OPEN-3
    await app.evaluate(({ dialog }, p) => {
        dialog.showOpenDialog = async (...a) => {
            const o = a.find(x => x && typeof x === 'object' && 'properties' in x) || {}
            globalThis.__openArgs = { hasParent: a.length > 1 && !!a[0] && typeof a[0].getTitle === 'function', filters: (o.filters || []).map(f => f.name + ':' + f.extensions.join('|')), defaultPath: o.defaultPath }
            return { canceled: false, filePaths: [p] }
        }
    }, path)
    await win.keyboard.press('Control+o')
    await sleep(250)
}
export const stubSave = (app, path) => app.evaluate(({ dialog }, p) => {
    globalThis.__saveCalls = 0
    dialog.showSaveDialog = async () => { globalThis.__saveCalls++; return { canceled: false, filePath: p } }
}, path)
export const saveCalls = (app) => app.evaluate(() => globalThis.__saveCalls ?? 0)

// A REAL OS-path drop: CDP drag events carrying native file paths, so Chromium builds
// File objects that webUtils.getPathForFile resolves (same as dropping from a file manager).
export async function dropFiles(win, files, x = 500, y = 300) {
    const cdp = await win.context().newCDPSession(win)
    const data = { items: [], files, dragOperationsMask: 1 }
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x, y, data })
    await cdp.detach().catch(() => {})
}

export async function closeViaX(app) {
    const proc = app.process()
    const exited = new Promise(r => proc.once('exit', r))
    const t0 = Date.now()
    await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && /index\.html/.test(w.webContents.getURL()))
        w?.close()
    }).catch(() => {})
    await Promise.race([exited, sleep(10000)])
    return { exited: proc.exitCode !== null || proc.signalCode !== null, ms: Date.now() - t0 }
}
export const mainWindows = (app) => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map(w => ({ url: w.webContents.getURL(), visible: w.isVisible(), bg: w.getBackgroundColor() })))
export const toastClear = (win) => waitFor(async () => (await toastText(win)).trim() === '', { timeout: 6000, what: 'toast to clear' }).catch(() => {})

// ---- File > Recent. The submenu is pure CSS (:hover on the wrapper) and both menus fade in (animation + translateY),
// so every step waits on the state it needs instead of assuming the previous mouse move has taken effect.
const menuDump = (win) => win.evaluate(() => {
    const vis = (e) => !!e && !!(e.offsetWidth || e.offsetHeight)
    const rc = [...document.querySelectorAll('span')].find(s => s.textContent.trim() === 'Recent')?.getBoundingClientRect()
    const hit = rc && document.elementFromPoint(rc.x + rc.width / 2, rc.y + rc.height / 2)
    const sub = document.querySelector('[class*=submenu]:not([class*=submenuWrapper])')
    return JSON.stringify({
        fileMenuOpen: vis(document.querySelector('[class*=dropdown]')), recentSpan: !!rc, hitAtRecent: hit ? (hit.className + ':' + hit.textContent.slice(0, 20)) : null,
        submenuDisplay: sub ? getComputedStyle(sub).display : 'no-element', submenuItems: sub ? [...sub.children].map(c => c.textContent.trim()) : null,
        running: document.getAnimations().filter(a => a.playState === 'running').length, hasFocus: document.hasFocus(), visibility: document.visibilityState,
        dialog: document.querySelector('[role=dialog]')?.innerText.slice(0, 80) ?? null, toast: [...document.querySelectorAll('[class*=toast]')].map(t => t.innerText).join('|').slice(0, 80),
    })
}).catch((e) => 'dump failed: ' + e.message)
const SUBMENU = '[class*=submenu]:not([class*=submenuWrapper])'   // [class*=submenu] alone also matches the always-visible wrapper
const animationsDone = (win, what) => waitFor(() => win.evaluate(() => document.getAnimations().every(a => a.playState !== 'running')), { timeout: 5000, every: 50, what })
// File menu open, Recent hovered and its submenu showing. Idempotent: a File click toggles, so it only clicks when the menu is closed.
export async function openRecentMenu(win, { timeout = 10000 } = {}) {
    try {
        const open = () => win.evaluate(() => [...document.querySelectorAll('[class*=dropdown]')].some(d => (d.offsetWidth || d.offsetHeight) && d.textContent.includes('Recent')))
        if (!(await open())) {
            await win.getByText('File', { exact: true }).first().click({ timeout })
            await waitFor(open, { timeout, every: 50, what: 'File menu open' })
        }
        await animationsDone(win, 'File menu fade-in finished')   // else Recent is still moving under the pointer
        await win.getByText('Recent', { exact: true }).hover({ timeout })
        await win.locator(SUBMENU).locator('> div').first().waitFor({ state: 'visible', timeout })
        await animationsDone(win, 'Recent submenu fade-in finished')
    } catch (e) { throw new Error(`File > Recent did not open: ${String(e.message).split('\n')[0]} | state ${await menuDump(win)}`) }
}
export async function openRecent(win, name, { timeout = 10000 } = {}) {
    await openRecentMenu(win, { timeout })
    try { await win.locator(SUBMENU).locator(`text=${name}`).first().click({ timeout }) }
    catch (e) { throw new Error(`click on Recent entry ${name} failed: ${String(e.message).split('\n').slice(0, 3).join(' ~ ')} | state ${await menuDump(win)}`) }
}
// Entries of the open File > Recent submenu, in order.
export const recentNames = (win) => win.evaluate((sel) => [...document.querySelector(sel).children].map(c => c.textContent.trim()), SUBMENU)
// Real-pointer path: from the centre of the "Recent" row to the centre of the first submenu entry, one pixel (along the longer axis)
// per mouse event with a pause, the way a slow hand moves. Playwright's own hover/click jump in one event and never cross the strip
// between the row and the submenu. Returns the pixels at which the submenu was no longer displayed (empty = it stayed open).
export async function slowPointerIntoSubmenu(win, { pause = 12 } = {}) {
    const g = await win.evaluate((sel) => {
        const c = (e) => { const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } }
        return { from: c(document.querySelector('[class*=submenuWrapper] > [class*=dropdownItem]')), to: c(document.querySelector(sel).firstElementChild) }
    }, SUBMENU)
    const n = Math.ceil(Math.max(Math.abs(g.to.x - g.from.x), Math.abs(g.to.y - g.from.y))), closed = []
    await win.mouse.move(g.from.x, g.from.y); await sleep(pause)
    for (let i = 1; i <= n; i++) {
        const x = g.from.x + (g.to.x - g.from.x) * i / n, y = g.from.y + (g.to.y - g.from.y) * i / n
        await win.mouse.move(x, y); await sleep(pause)
        const d = await win.evaluate((sel) => getComputedStyle(document.querySelector(sel)).display, SUBMENU)
        if (d === 'none') closed.push(Math.round(x) + ',' + Math.round(y))
    }
    return closed
}
