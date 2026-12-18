// E2E against the INSTALLED Windows build (generated from packaged.mjs, then Windows-adapted; see electron/e2e/README-win in the report).
//   node electron\e2e\packaged-win.mjs "C:\...\Notepad Flux.exe" [--target=installed] [--only=...]   (run in the interactive desktop session)
// Never touches real app data: every launch uses NOTEPAD_FLUX_USER_DATA=<temp dir>.
import { realpathSync, mkdtempSync, writeFileSync, readFileSync, mkdirSync, symlinkSync, existsSync, rmSync, readdirSync, lstatSync, linkSync, statSync, renameSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { launch } from './lib/launch.mjs'
import { stockCaretSequence } from './lib/rtl-control.mjs'
import { multiWindow, overrideScenarios, orphanRows } from './lib/scenarios.mjs'
import { check, na, assert, eq, sleep, waitFor, results, tally, writeResults, setSmoke, recordFailure, scenarioCrashed, launched, diag, reap, setDiagFile, launchStats, absorbLaunchNoise, killAppsOf } from './lib/harness.mjs'
import * as ui from './lib/ui.mjs'
// exact URL match on the openExternal log (array of URLs), not a substring test
const openedUrl = (urls, want) => urls.some(u => { try { return new URL(u).href === new URL(want).href } catch { return false } })

const here = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const binary = argv.find(a => !a.startsWith('--'))
const flag = (n) => argv.some(a => a === `--${n}`)
const target = (argv.find(a => a.startsWith('--target=')) || '--target=unpacked').slice(9)
if (!binary || !existsSync(binary)) { console.error('usage: packaged.mjs <binary> [--target=name] [--smoke] [--no-sandbox]'); process.exit(2) }
if (process.platform !== 'win32') { console.error('packaged-win.mjs is for Windows; use packaged.mjs on Linux'); process.exit(2) }
setSmoke(flag('smoke'))
const only = (argv.find(a => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean)
const want = (n) => only.length === 0 || only.includes(n)

const shots = join(here, '../../Docs/internal/e2e/shots'); mkdirSync(shots, { recursive: true })
const icacls = (f, ...a) => execFileSync('icacls', [f, ...a], { stdio: 'ignore' })
const denyRead = (f) => icacls(f, '/deny', `${process.env.USERNAME}:(R)`)
const allowRead = (f) => icacls(f, '/remove:d', process.env.USERNAME)
const setRO = (f) => execFileSync('attrib', ['+R', f], { stdio: 'ignore' })
const tmp = (p) => mkdtempSync(join(tmpdir(), p))
const cleanup = []
let noSandbox = flag('no-sandbox')
let sandboxNote = noSandbox ? 'launched with --no-sandbox (requested)' : 'launched WITH chromium sandbox'
const env = /\.AppImage$/.test(binary) ? { APPIMAGE_EXTRACT_AND_RUN: '1' } : {}
const pageErrors = []
// Electron resolves a beforeunload block itself (will-prevent-unload); Playwright's auto-dismiss then races it.
// Anything else (a failed launch leaves Playwright-internal promises rejected) is a FAIL against the running check, not a dead run.
process.on('unhandledRejection', (e) => { if (/handleJavaScriptDialog/.test(String(e?.message) + String(e?.method)) || absorbLaunchNoise(e)) return; recordFailure('UNHANDLED-' + (globalThis.__cur ?? 'pre-check'), 'unhandled promise rejection', e) })
process.on('uncaughtException', (e) => recordFailure('UNCAUGHT-' + (globalThis.__cur ?? 'pre-check'), 'uncaught exception', e))

// the app's stderr as Playwright logged it in the call log of a failed electron.launch ([pid][err] lines)
const errLines = (e) => String(e?.message).split('\n').filter(l => /\[err\]/.test(l)).map(l => l.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(0, 300)).slice(-30)
async function L(userData, extra = {}) {
    // (since 166b8cd the single-instance lock follows NOTEPAD_FLUX_USER_DATA, so instances may coexist: no leftover-process kill here)
    const go = (ns) => launch({ binary, userData, extraArgs: ns ? ['--no-sandbox'] : [], env: { ...env, ...extra.env } })
    let r
    try { r = await go(noSandbox) } catch (e) {
        if (noSandbox) throw e
        if (e?.name === 'TimeoutError') launchStats.retries++
        diag('launch failed: ' + String(e.message).split('\n')[0], { userData, stderr: errLines(e) })
        if (userData) killAppsOf(userData)   // the abandoned app must not hold the single-instance lock for the retry
        console.log('NOTE sandboxed launch failed (' + String(e.message).split('\n').slice(0, 12).join(' ~ ').slice(0, 900) + '); retrying --no-sandbox')   // the call log holds the app's stderr: keep it, a 60 s hang here is otherwise invisible (B10)
        noSandbox = true; sandboxNote = 'DEVIATION: sandboxed launch failed, ran with --no-sandbox'
        try { r = await go(true) } catch (e2) { diag('retry launch failed: ' + String(e2.message).split('\n')[0], { userData, stderr: errLines(e2) }); throw e2 }
    }
    launched.add(r.app); r.app.once('close', () => launched.delete(r.app))
    r.win.on('pageerror', e => pageErrors.push(`[during ${globalThis.__cur}] ` + String(e.stack || e).replace(/\s+/g, ' ').slice(0, 400)))
    // The renderer loads the saved session ~1-2s after the window is up; actions inside that window hit a
    // tab-id race (see RACE-1). Every scenario except RACE-1 waits it out so one defect does not mask the rest.
    await sleep(extra.settle ?? 2500)
    return r
}
const logOf = (ud) => { try { return readFileSync(join(ud, 'logs', 'main.log'), 'utf8') } catch { return '' } }
// a 60x30 SVG: the 1x1 PNG below is too small to click reliably
const BIG = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='60'%20height='30'%3E%3Crect%20width='60'%20height='30'%20fill='red'/%3E%3C/svg%3E"
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

// ---------------------------------------------------------------- scenario 1: core
const U1 = tmp('nf-u1-'), W = tmp('nf-w1-'); cleanup.push(U1, W)
const granted = join(W, 'granted.md'); writeFileSync(granted, 'granted original\n')
const gdir = join(W, 'gdir'); mkdirSync(gdir)
const outside = join(W, 'outside-secret.txt'); writeFileSync(outside, 'SECRET-OUTSIDE\n')
symlinkSync(outside, join(gdir, 'escape.md'))
const swapped = join(W, 'swapped.md'); writeFileSync(swapped, 'swap me\n')
// Persisted grants as main would have written them in an earlier session (the grants file is main-owned).
const realdir = join(W, 'realdir'); mkdirSync(realdir); const linkdir = join(W, 'linkdir'); symlinkSync(realdir, linkdir)
writeFileSync(join(realdir, 'n.md'), 'via link\n')
const dotted = join(W, 'notes..md'); writeFileSync(dotted, 'dotted body\r\n'); const dotted2 = join(W, 'v1..2.md'); writeFileSync(dotted2, 'v12\n')
// LEGACY format (bare path strings, as written before 5edfcb1): main must migrate it to [{path, real}] on first load.
writeFileSync(join(U1, 'authorized-paths.json'), JSON.stringify([granted, gdir, swapped, join(linkdir, 'n.md')]))

setDiagFile(join(here, '../../Docs/internal/e2e/diag-windows.log'))
let app, win
if (want('core')) try {
try {
    ;({ app, win } = await L(U1))
} catch (e) {
    await check('LAUNCH-1', 'launch', 'packaged binary starts and exposes the preload bridge', () => { throw e }, { smoke: true })
    writeResults(join(here, '../../Docs/internal/e2e/results-windows.json'), target, { binary, sandbox: sandboxNote })
    process.exit(1)
}

await check('LAUNCH-1', 'launch', 'packaged binary starts, splash then main window with window.electronAPI', async () => {
    assert(await win.evaluate(() => typeof window.electronAPI?.saveFile === 'function'), 'no electronAPI.saveFile')
    const argvMain = await app.evaluate(() => process.argv)
    const packaged = await app.evaluate(({ app }) => app.isPackaged)
    assert(packaged, 'app.isPackaged false')
    assert(/app\.asar/.test(win.url()), 'renderer not served from app.asar: ' + win.url())
    const sb = argvMain.includes('--no-sandbox')
    assert(sb === noSandbox, `argv --no-sandbox=${sb} but expected ${noSandbox}`)
    return sandboxNote
}, { smoke: true })

await check('SEC-1', 'security', 'webPreferences: contextIsolation on, sandbox on, nodeIntegration off', async () => {
    const wps = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
        .filter(w => /index\.html/.test(w.webContents.getURL())).map(w => w.webContents.getLastWebPreferences()))
    assert(wps.length >= 1, 'no main window')
    for (const p of wps) { eq(p.contextIsolation, true, 'contextIsolation'); eq(p.sandbox, true, 'sandbox'); assert(!p.nodeIntegration, 'nodeIntegration on') }
    // and page world really has no node
    eq(await win.evaluate(() => [typeof require, typeof process, typeof Buffer]), ['undefined', 'undefined', 'undefined'], 'node globals in page')
}, { smoke: true })

await check('SEC-2', 'security', 'no self-authorization on page bridge (authorizePaths/getPathForFile absent)', async () => {
    const keys = await win.evaluate(() => Object.keys(window.electronAPI))
    for (const k of ['authorizePaths', 'getPathForFile']) assert(!keys.includes(k), `bridge exposes ${k}`)
    return 'bridge keys: ' + keys.join(',')
}, { smoke: true })

await check('SEC-3', 'security', 'file-exists answers only for granted paths (true/false), null otherwise', async () => {
    const r = await win.evaluate(async (p) => [await window.electronAPI.fileExists(p.granted), await window.electronAPI.fileExists('C:\\Windows\\win.ini'),
        await window.electronAPI.fileExists(p.ungrantedNew), await window.electronAPI.fileExists(42), await window.electronAPI.fileExists('relative.md')],
        { granted, ungrantedNew: join(W, 'nope.md') })
    eq(r, [true, null, null, null, null])
}, { smoke: true })

await check('SEC-4', 'security', 'ungranted path cannot be read or written through the bridge (and nothing is created)', async () => {
    const never = join(W, 'never-granted.md')
    const r = await win.evaluate(async (p) => {
        const t = async (f) => { try { await f(); return 'NOT DENIED' } catch (e) { return String(e.message) } }
        return {
            read: await t(() => window.electronAPI.readFileContent('C:\\Windows\\win.ini')),
            readRel: await t(() => window.electronAPI.readFileContent('granted.md')),
            readDots: await t(() => window.electronAPI.readFileContent(p.W + '/gdir/../outside-secret.txt')),
            write: await t(() => window.electronAPI.saveFile({ filePath: p.never, content: 'x' })),
            writeEtc: await t(() => window.electronAPI.saveFile({ filePath: 'C:\\Windows\\Temp\\nf-never-' + Date.now(), content: 'x' })),
            outsideRead: await t(() => window.electronAPI.readFileContent(p.outside)),
        }
    }, { W, never, outside })
    for (const [k, v] of Object.entries(r)) assert(/not authorized|Unauthorized|internal system error/i.test(v), `${k}: ${v}`)
    assert(!existsSync(never), 'ungranted write created a file')
    return JSON.stringify(r)
}, { smoke: true })

await check('SEC-5a', 'security', 'symlink inside a granted directory pointing outside is refused (read + write; target untouched)', async () => {
    const link = join(gdir, 'escape.md')
    const r = await win.evaluate(async (l) => {
        const t = async (f) => { try { const v = await f(); return 'NOT DENIED ' + JSON.stringify(v) } catch (e) { return String(e.message) } }
        return [await t(() => window.electronAPI.readFileContent(l)), await t(() => window.electronAPI.saveFile({ filePath: l, content: 'PWNED' }))]
    }, link)
    for (const v of r) assert(/not authorized|Unauthorized|internal system error/i.test(v), v)
    eq(readFileSync(outside, 'utf8'), 'SECRET-OUTSIDE\n', 'outside file changed')
    return 'grant for gdir was seeded into authorized-paths.json (main never grants directories itself)'
})
await check('SEC-5b', 'security', 'granted file replaced by a symlink to another file is refused', async () => {
    rmSync(swapped); symlinkSync(outside, swapped)
    const r = await win.evaluate(async (p) => { try { return 'NOT DENIED ' + await window.electronAPI.readFileContent(p) } catch (e) { return String(e.message) } }, swapped)
    assert(/not authorized|Unauthorized|internal system error/i.test(r), r)
})
await check('SEC-5c', 'security', 'positive control: granted dir allows a real file inside it', async () => {
    const inside = join(gdir, 'ok.md'); writeFileSync(inside, 'inside\n')
    eq(await win.evaluate((p) => window.electronAPI.readFileContent(p), inside), 'inside\n')
})

await check('MIG-1', 'grants', 'a legacy authorized-paths.json (bare strings) is migrated to [{path, real}] on first load; a legacy grant through a symlinked dir keeps working and stays bound', async () => {
    const g = JSON.parse(readFileSync(join(U1, 'authorized-paths.json'), 'utf8'))
    assert(Array.isArray(g) && g.length === 4 && g.every(e => e && typeof e === 'object' && typeof e.path === 'string' && typeof e.real === 'string'), 'not migrated: ' + JSON.stringify(g).slice(0, 300))
    const viaLink = g.find(e => e.path === join(linkdir, 'n.md')); eq(viaLink.real, join(realpathSync(realdir), 'n.md'), 'real path captured for the symlinked-dir grant')
    eq(await win.evaluate((p) => window.electronAPI.readFileContent(p), join(linkdir, 'n.md')), 'via link\n')
    // swap AFTER migration: refused
    const n = join(realdir, 'n.md'); rmSync(n); symlinkSync(outside, n)
    const r = await win.evaluate(async (p) => { try { return 'NOT DENIED ' + await window.electronAPI.readFileContent(p) } catch (e) { return String(e.message) } }, join(linkdir, 'n.md'))
    assert(/not authorized|Unauthorized|internal system error/i.test(r), r); rmSync(n); writeFileSync(n, 'via link\n')
    return 'migrated entries: ' + g.length
}, { smoke: true })
await check('DOTDOT-1', 'grants', 'file names containing ".." (notes..md, v1..2.md) can be opened, dropped, saved in place; a real ".." segment is still refused', async () => {
    const sec = join(W, 'gdir-dd'); mkdirSync(sec)
    await ui.openViaDialog(app, win, dotted2); await waitFor(async () => (await ui.activeTitle(win)) === 'v1..2.md', { what: 'v1..2.md open' }); await sleep(400)
    await ui.stubSave(app, join(W, 'NO.md')); await ui.typeAtEnd(win, 'X'); await win.keyboard.press('Control+s')
    await waitFor(() => readFileSync(dotted2, 'utf8') === 'v12\nX', { what: 'v1..2.md saved' }); eq(await ui.saveCalls(app), 0, 'save dialog shown')
    await ui.dropFiles(win, [dotted]); await waitFor(async () => (await ui.activeTitle(win)) === 'notes..md', { what: 'dropped notes..md' })
    await ui.typeAtEnd(win, 'Y'); await win.keyboard.press('Control+s')
    await waitFor(() => readFileSync(dotted, 'utf8') === 'dotted body\r\nY', { what: 'notes..md saved (CRLF kept)' })
    const bad = await win.evaluate(async (p) => { try { return 'NOT DENIED ' + await window.electronAPI.saveFile({ filePath: p, content: 'x' }) } catch (e) { return String(e.message) } }, sec + '/../notes..md')
    assert(/not authorized|Unauthorized|internal system error/i.test(bad), 'traversal: ' + bad)
    for (let k = 0; k < 2; k++) { await waitFor(async () => !(await ui.tabsInfo(win)).find(t => t.active)?.dirty, { what: 'clean tab before Ctrl+W' }); await win.keyboard.press('Control+w'); await sleep(300) }
})
await check('SYM-2', 'grants', 'opening through a symlinked directory and saving in place works (grant bound to the real path at grant time)', async () => {
    const viaLink = join(linkdir, 'n.md')
    await ui.openViaDialog(app, win, viaLink); await waitFor(async () => (await ui.activeTitle(win)) === 'n.md', { what: 'n.md' }); await sleep(400)
    await ui.stubSave(app, join(W, 'NO2.md')); await ui.typeAtEnd(win, 'Z'); await win.keyboard.press('Control+s')
    await waitFor(() => readFileSync(join(realdir, 'n.md'), 'utf8') === 'via link\nZ', { what: 'saved through the link' }); eq(await ui.saveCalls(app), 0)
    await waitFor(async () => !(await ui.tabsInfo(win)).find(t => t.active)?.dirty, { what: 'clean tab before Ctrl+W' }); await win.keyboard.press('Control+w'); await sleep(300)
})
await check('CASE-1', 'grants', 'one file, several spellings (lower-case drive, forward slashes, different name case): a grant made for one spelling covers the others for read/save, and authorized-paths.json stores Windows paths', async () => {
    const f = join(W, 'CaseFile.md'); writeFileSync(f, 'case\n')
    const lower = f.replace(/^([A-Z]):/, (m, d) => d.toLowerCase() + ':')
    await ui.openViaDialog(app, win, lower); await waitFor(async () => (await ui.activeTitle(win)) === 'CaseFile.md', { what: 'case open' }); await sleep(400)
    const variants = { upperDrive: f, fwd: f.replace(/\\/g, '/'), nameCase: f.replace('CaseFile.md', 'casefile.MD'), lower }
    const res = await win.evaluate(async (v) => { const o = {}; for (const [k, p] of Object.entries(v)) { try { o[k] = await window.electronAPI.readFileContent(p) } catch (e) { o[k] = 'ERR ' + e.message.split(': ').pop() } } return o }, variants)
    const bad = Object.entries(res).filter(([, v]) => v !== 'case\n'); const g = JSON.parse(readFileSync(join(U1, 'authorized-paths.json'), 'utf8')).filter(e => /casefile/i.test(e.path || e))
    assert(bad.length === 0, 'spellings refused: ' + JSON.stringify(Object.fromEntries(bad)) + ' | grant stored as ' + JSON.stringify(g))
    await win.keyboard.press('Control+w'); await sleep(300)
    return 'grant stored as ' + JSON.stringify(g)
})
await check('UNC-1', 'grants', 'a file on a network share (\\\\host.lan\\Data) opens, saves in place, and is granted with a UNC path', async () => {
    const unc = '\\\\host.lan\\Data\\nf-unc-test.md'
    try { writeFileSync(unc, 'unc body\n') } catch (e) { throw new Error('share not writable from the test: ' + e.code) }
    try {
        await ui.openViaDialog(app, win, unc); await waitFor(async () => (await ui.activeTitle(win)) === 'nf-unc-test.md', { what: 'unc open' }); await sleep(400)
        await ui.stubSave(app, join(W, 'NO3.md')); await ui.typeAtEnd(win, 'U'); await win.keyboard.press('Control+s')
        await waitFor(() => readFileSync(unc, 'utf8') === 'unc body\nU', { what: 'unc saved' }); eq(await ui.saveCalls(app), 0)
        await waitFor(async () => !(await ui.tabsInfo(win)).find(t => t.active)?.dirty, { what: 'clean tab before Ctrl+W' }); await win.keyboard.press('Control+w'); await sleep(300)
    } finally { try { rmSync(unc) } catch { /* ignore */ } }
})
await check('SEC-6', 'security', 'window.open / navigation to foreign origins denied; http(s) goes to the OS browser only; file:/javascript: blocked', async () => {
    await app.evaluate(({ shell }) => { globalThis.__ext = []; shell.openExternal = async (u) => { globalThis.__ext.push(u) } })
    const winsBefore = (await ui.mainWindows(app)).length
    await win.evaluate(() => { window.open('https://example.com/a'); window.open('javascript:alert(1)'); window.open('ftp://x.test/') })
    await sleep(800)
    const ext = await app.evaluate(() => globalThis.__ext)
    const winsAfter = (await ui.mainWindows(app)).length
    eq(winsAfter, winsBefore, 'a window opened')
    assert(openedUrl(ext, 'https://example.com/a'), 'https not handed to OS browser: ' + ext)
    assert(!ext.some(u => /^(javascript|file|ftp):/.test(u)), 'unsafe scheme reached openExternal: ' + ext)
    return 'ext=' + JSON.stringify(ext)
}, { smoke: true })
await check('SEC-6c', 'security', 'window.open of a foreign file: URL (not the app) does not open a window with the preload bridge', async () => {
    const before = (await ui.mainWindows(app)).length
    await win.evaluate(() => { window.open('file:///C:/Windows/win.ini', '_blank') })
    await sleep(1200)
    const wins = await ui.mainWindows(app)
    const extra = wins.filter(w => !/app\.asar\/dist\/index\.html/.test(w.url) && w.url !== '')
    // clean up so later UI checks are not covered by a stray window
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => { if (!/app\.asar\/dist\/index\.html/.test(w.webContents.getURL())) w.destroy() }))
    const hadBridge = wins.length > before
    assert(!hadBridge, 'window.open(file:///C:/Windows/win.ini) opened a new app window (preload attached) with url ' + JSON.stringify(extra.map(w => w.url)))
})
await check('SEC-6d', 'security', 'app-page rule with real Windows URLs: the own page (even with a lower-case drive/path) is allowed; another local file, a UNC share and a network URL are not', async () => {
    const own = await win.evaluate(() => location.href.split('#')[0]); assert(/^file:\/\/\/[A-Z]:\//.test(own), 'own url ' + own)
    const wins = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.webContents.getURL()))
    const before = (await wins()).length
    for (const u of ['file:///C:/Windows/win.ini', 'file://host.lan/Data/x.html', 'file:///D:/x.html']) { await win.evaluate((x) => { window.open(x, '_blank') }, u); await sleep(700) }
    const afterDenied = await wins(); eq(afterDenied.length, before, 'a foreign file window opened: ' + JSON.stringify(afterDenied))
    await win.evaluate((x) => { window.open(x, '_blank') }, own.replace('file:///C:', 'file:///c:').replace('/Users/', '/users/')); await sleep(1500)
    const afterOwn = await wins(); assert(afterOwn.length === before + 1, 'own page with lower-case drive/path was refused (windows ' + afterOwn.length + ')')
    await app.evaluate(({ BrowserWindow }) => { const ws = BrowserWindow.getAllWindows().sort((a, b) => b.id - a.id); ws[0].destroy() })
    return 'own URL ' + own
})
await check('SEC-7', 'security', 'open-external bridge: only http/https/mailto reach the OS', async () => {
    await app.evaluate(() => { globalThis.__ext = [] })
    await win.evaluate(async () => { for (const u of ['file:///C:/Windows/win.ini', 'smb://h/s', 'javascript:1', 'https://ok.test/', 'mailto:a@b.c']) await window.electronAPI.openExternal(u) })
    eq(await app.evaluate(() => globalThis.__ext), ['https://ok.test/', 'mailto:a@b.c'])
})
await check('SEC-8', 'security', 'a script-built File has no native path: openDroppedFile resolves null and grants nothing', async () => {
    const r = await win.evaluate(async () => [await window.electronAPI.openDroppedFile(new File(['x'], 'etc-hostname.md')),
        await window.electronAPI.fileExists('C:\\Windows\\win.ini')])
    eq(r, [null, null])
})
await check('SEC-9', 'security', 'safeStorage available (keyring) and encrypt/decrypt round-trips with ciphertext != plaintext', async () => {
    const r = await win.evaluate(async () => {
        const s = window.electronAPI.safeStorage; if (!(await s.isAvailable())) return { avail: false }
        const c = await s.encrypt('secret-é')
        return { avail: true, c: c !== 'secret-é', d: await s.decrypt(c), b: typeof s.backend === 'function' ? await s.backend() : '(no backend on bridge)' }
    })
    assert(r.avail, 'safeStorage unavailable (keyring missing in this environment)')
    assert(r.c && r.d === 'secret-é', JSON.stringify(r))
    // Key cleanup (crypto.js) only drops the plaintext key on a real keyring: the bridge must report it.
    assert(typeof r.b === 'string' && r.b !== '(no backend on bridge)', 'safeStorage.backend missing on bridge: ' + JSON.stringify(r))
    return 'backend ' + r.b
}, { smoke: true })

await check('LOG-1', 'log', 'main.log has start block (version, packaged:true, safeStorage backend) and no file content', async () => {
    // The keyring line is written from an async .then after startup: wait for it, and require it as its own line (not just any 'safeStorage: true').
    await waitFor(() => /^.*\bkeyring \{[^}]*safeStorage: true/m.test(logOf(U1)), { what: 'keyring { safeStorage: true } log line' })
    const t = logOf(U1)
    assert(/start \{/.test(t) && /packaged: true/.test(t) && /safeStorageBackend: '/.test(t), 'start block incomplete')
    return (t.match(/version: '([^']+)'/) || [])[0] + ' ' + (t.match(/safeStorageBackend: '([^']+)'/) || [])[0]
}, { smoke: true })

await check('WIN-1', 'window', 'window background colour set explicitly (no white flash): matches theme', async () => {
    const w = (await ui.mainWindows(app)).find(w => /index\.html/.test(w.url))
    assert(/^#(1E1E1E|FFFFFF)$/i.test(w.bg), 'bg ' + w.bg)
    return 'bg ' + w.bg + ' (light host theme)'
})

const wco = () => win.evaluate(() => { const o = navigator.windowControlsOverlay; const r = o && o.getTitlebarAreaRect(); const rc = (e) => { const q = e && e.getBoundingClientRect(); return q && { l: Math.round(q.left), t: Math.round(q.top), r: Math.round(q.right), b: Math.round(q.bottom) } }
    return { cls: document.body.className, plat: window.electronAPI.platform, visible: !!(o && o.visible), area: r && { x: r.x, y: r.y, w: r.width, h: r.height }, innerW: innerWidth,
        plus: rc(document.querySelector('[title^="New Tab"]')), tabs: rc(document.querySelector('[class*=tabsList]')), bar: rc(document.querySelector('[class*=tabsContainer]')), settings: rc(document.querySelector('[title*="Settings" i], [aria-label*="Settings" i]')), firstTab: rc(document.querySelector('[class*=tabsList] > div')) } })
await check('WIN-2', 'window', 'Windows chrome: titleBarStyle hidden with the caption-button overlay; body.platform-win32; platform bridge = win32', async () => {
    const r = await wco()
    eq(r.plat, 'win32'); assert(/\bplatform-win32\b/.test(r.cls), 'body class: ' + r.cls)
    assert(r.visible, 'navigator.windowControlsOverlay not visible: no title-bar overlay'); assert(r.area.h === 40, 'overlay height ' + r.area.h)
    return JSON.stringify(r.area) + ' of ' + r.innerW + 'px'
}, { smoke: true })
await check('WIN-5', 'window', 'tab strip and "+" button stay clear of the caption buttons (overlay rectangle vs strip rectangles), at 1200px and at the 400px minimum width', async () => {
    const check1 = async (label) => { const r = await wco(); const right = r.area.x + r.area.w
        assert(r.plus.r <= right, `${label}: "+" button ${JSON.stringify(r.plus)} reaches into the caption buttons (free area ends at x=${right})`)
        assert(r.tabs.r <= right, `${label}: tab list ${JSON.stringify(r.tabs)} runs under the caption buttons (x>${right})`)
        assert(r.bar.r <= right + 1 || r.plus.r <= right, `${label}: bar ${JSON.stringify(r.bar)}`)
        return `${label}: free area to x=${right}, plus ${JSON.stringify(r.plus)}, tabs ${JSON.stringify(r.tabs)}` }
    const n1 = await check1('1200px')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => /index\.html/.test(w.webContents.getURL())).setSize(400, 600)); await sleep(700)
    for (let i = 0; i < 12; i++) await win.keyboard.press('Control+n'); await sleep(500)
    const n2 = await check1('400px, 13 tabs')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => /index\.html/.test(w.webContents.getURL())).setSize(1200, 800)); await sleep(500)
    return n1 + ' | ' + n2
}, { smoke: true })

// ---- open / save
const ed = () => win.locator('.cm-content')
await check('OPEN-1', 'open', 'Ctrl+O (dialog stubbed) opens a text file into a tab; grant + log line', async () => {
    await ui.openViaDialog(app, win, granted)
    await waitFor(async () => (await ui.activeTitle(win)) === 'granted.md', { what: 'tab granted.md' })
    assert((await ui.editorText(win)).includes('granted original'), 'content not in editor')
    assert(/open: picked .*granted\.md/.test(logOf(U1)), 'no open: picked log')
    return 'dialog stubbed; real IPC read-file handler'
}, { smoke: true })

await check('OPEN-3', 'open', 'Open dialog is parented to the app window, offers Text + All Files filters, and starts in the last-used folder (QA 5/6)', async () => {
    const a = await app.evaluate(() => globalThis.__openArgs)
    assert(a.hasParent, 'dialog not parented to a window'); assert(a.filters.some(f => /^Text:/.test(f)) && a.filters.some(f => /^All Files:\*$/.test(f)), 'filters: ' + a.filters)
    const sub = join(W, 'sub-for-lastdir'); mkdirSync(sub); const lf2 = join(sub, 'l.md'); writeFileSync(lf2, 'l\n')
    await ui.openViaDialog(app, win, lf2); await waitFor(async () => (await ui.activeTitle(win)) === 'l.md', { what: 'l.md' })
    await ui.openViaDialog(app, win, granted); await sleep(500)
    const b = await app.evaluate(() => globalThis.__openArgs); eq(b.defaultPath, sub, 'defaultPath after opening from ' + sub)
    for (let k = 0; k < 2; k++) { await waitFor(async () => !(await ui.tabsInfo(win)).find(t => t.active)?.dirty, { what: 'clean tab before Ctrl+W' }); await win.keyboard.press('Control+w'); await sleep(300) }
    await ui.openViaDialog(app, win, granted); await waitFor(async () => (await ui.activeTitle(win)) === 'granted.md', { what: 'reopen granted' })
    return 'filters ' + a.filters.join(' ; ')
})
await check('APP-VER', 'launch', 'status bar version equals app.getVersion() and package.json', async () => {
    const v = await app.evaluate(({ app }) => app.getVersion()); const st = (await ui.status(win))[0]
    eq(st, 'v' + v, 'status bar'); eq(v, JSON.parse(readFileSync(existsSync(join(here, '../../package-repo.json')) ? join(here, '../../package-repo.json') : join(here, '../../package.json'), 'utf8')).version, 'package.json')
    return 'version ' + v + ' (run sheet expects 1.4.0: not bumped yet)'
}, { smoke: true })
await check('SAVE-1', 'save', 'type + Ctrl+S saves in place (no dialog); bytes on disk; dirty mark clears', async () => {
    await ui.stubSave(app, join(W, 'SHOULD-NOT-BE-USED.md'))
    await ui.typeAtEnd(win, 'added line')
    await waitFor(async () => (await ui.tabsInfo(win)).find(t => t.active)?.dirty, { what: 'dirty mark after typing' })
    await win.keyboard.press('Control+s')
    await waitFor(() => readFileSync(granted, 'utf8') === 'granted original\nadded line', { what: 'file bytes' })
    await waitFor(async () => !(await ui.tabsInfo(win)).find(t => t.active).dirty, { what: 'dirty to clear' })
    eq(await ui.saveCalls(app), 0, 'save dialog was shown')
}, { smoke: true })

await check('SAVE-2', 'save', 'Save As writes new file, retitles tab, keeps original untouched', async () => {
    const dst = join(W, 'sub dir', 'ünï copy.md'); mkdirSync(dirname(dst))
    await ui.stubSave(app, dst)
    await win.keyboard.press('Control+Shift+S')
    await waitFor(() => existsSync(dst), { what: 'Save As file' })
    eq(readFileSync(dst, 'utf8'), 'granted original\nadded line')
    await waitFor(async () => (await ui.activeTitle(win)) === 'ünï copy.md', { what: 'tab retitled' })
    eq(readFileSync(granted, 'utf8'), 'granted original\nadded line')
    assert(/save-as: picked .*copy\.md/.test(logOf(U1)), 'no save-as log')
    // the Save-As target is now granted: a further in-place save works without a dialog
    await ui.typeAtEnd(win, '!'); await ui.stubSave(app, join(W, 'x.md')); await win.keyboard.press('Control+s')
    await waitFor(() => readFileSync(dst, 'utf8').endsWith('added line!'), { what: 'in-place save after Save As' })
    eq(await ui.saveCalls(app), 0)
}, { smoke: true })

await check('SAVE-3', 'save', 'Ctrl+N then Ctrl+S on an untitled tab opens Save As', async () => {
    const dst = join(W, 'fresh.md'); await ui.stubSave(app, dst)
    await win.keyboard.press('Control+n'); await sleep(300); await ui.typeAtEnd(win, 'brand new')
    await win.keyboard.press('Control+s')
    await waitFor(() => existsSync(dst) && readFileSync(dst, 'utf8') === 'brand new', { what: 'new file saved' })
    eq(await ui.saveCalls(app), 1)
})

// CRLF + BOM
const crlf = join(W, 'crlf-bom.md'); writeFileSync(crlf, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('one\r\ntwo\r\n')]))
const lf = join(W, 'plain-lf.md'); writeFileSync(lf, 'a\nb\n')
await check('EOL-1', 'status bar', 'status bar shows real EOL/charset: CRLF + UTF-8 BOM, then LF + UTF-8 for an LF file', async () => {
    await ui.openViaDialog(app, win, crlf)
    await waitFor(async () => (await ui.status(win)).includes('CRLF'), { what: 'CRLF in status' })
    assert((await ui.status(win)).includes('UTF-8 BOM'), 'status: ' + await ui.status(win))
    await ui.openViaDialog(app, win, lf)
    await waitFor(async () => (await ui.status(win)).includes('LF') && (await ui.status(win)).includes('UTF-8'), { what: 'LF/UTF-8' })
    assert(!(await ui.status(win)).some(s => /%/.test(s)), 'fake zoom indicator still present')
}, { smoke: true })
await check('EOL-2', 'save', 'Save keeps CRLF + BOM: typed Enter becomes CRLF on disk, BOM kept (bytes)', async () => {
    await ui.openViaDialog(app, win, crlf)
    await waitFor(async () => (await ui.activeTitle(win)) === 'crlf-bom.md' || true)
    await sleep(600)
    await ui.typeAtEnd(win, 'X'); await win.keyboard.press('Enter'); await win.keyboard.type('Y')
    await win.keyboard.press('Control+s')
    await waitFor(() => readFileSync(crlf).toString('latin1').includes('Y'), { what: 'crlf file saved' })
    const b = readFileSync(crlf)
    eq([...b.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'BOM')
    const body = b.subarray(3).toString('utf8')
    assert(!/(^|[^\r])\n/.test(body), 'bare LF in CRLF file: ' + JSON.stringify(body))
    assert(body.startsWith('one\r\ntwo\r\n') && body.endsWith('Y'), JSON.stringify(body))
}, { smoke: true })
await check('EOL-3', 'save', 'Save As of a CRLF+BOM tab keeps CRLF and BOM in the copy (bytes)', async () => {
    const dst = join(W, 'crlf-copy.md'); await ui.stubSave(app, dst)
    await win.keyboard.press('Control+Shift+S')
    await waitFor(() => existsSync(dst), { what: 'copy' })
    await sleep(300)
    const b = readFileSync(dst)
    eq([...b.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'BOM in copy')
    assert(!/(^|[^\r])\n/.test(b.subarray(3).toString('utf8')), 'bare LF in copy')
    assert(b.includes('\r\n'), 'no CRLF in copy')
}, { smoke: true })
await check('EOL-4', 'save', 'LF file stays LF (no CR introduced) on Save', async () => {
    await ui.openViaDialog(app, win, lf); await sleep(700)
    await ui.typeAtEnd(win, 'c'); await win.keyboard.press('Control+s')
    await waitFor(() => readFileSync(lf, 'utf8').includes('c'), { what: 'lf saved' })
    eq(readFileSync(lf, 'utf8'), 'a\nb\nc')
})

const spaced = join(W, 'spaced ünïcode name.md'); writeFileSync(spaced, 'x\n'); const empty = join(W, 'empty.md'); writeFileSync(empty, '')
await check('OPEN-2', 'open', 'empty file and a spaced/unicode filename open; unicode-named file saves in place with the right tab title', async () => {
    await ui.openViaDialog(app, win, empty); await sleep(500)
    await ui.openViaDialog(app, win, spaced); await waitFor(async () => (await ui.activeTitle(win)) === 'spaced ünïcode name.md', { what: 'title' })
    await sleep(400); await ui.typeAtEnd(win, 'edit'); await win.keyboard.press('Control+s')
    await waitFor(() => readFileSync(spaced, 'utf8') === 'x\nedit', { what: 'unicode file saved' })
    assert((await ui.tabsInfo(win)).some(t => t.title === 'empty.md'), 'empty.md tab missing')
})

// binary + errors
const binf = join(W, 'binary.bin'); writeFileSync(binf, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1, 2, 0, 0xff]))
const rnd = join(W, 'random.bin'); writeFileSync(rnd, Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37 + 11) & 255)))
await check('ERR-1', 'errors', 'binary files (NUL bytes) are refused with "Not a text file." and no tab opens', async () => {
    for (const f of [binf, rnd]) {
        await ui.toastClear(win)
        const before = (await ui.tabsInfo(win)).length
        await ui.openViaDialog(app, win, f)
        await ui.waitToast(win, /Not a text file\./)
        eq((await ui.tabsInfo(win)).length, before, 'tab opened for ' + basename(f))
    }
    assert(/\[error\].*read-file/.test(logOf(U1)), 'no [error] read-file line')
}, { smoke: true })
await check('ERR-2', 'errors', 'unreadable file (ACL deny read) surfaces "Permission denied."; missing file and folder give their own messages; app keeps working', async () => {
    const f = join(W, 'noperm.md'); writeFileSync(f, 'x'); denyRead(f)
    await ui.toastClear(win); await ui.openViaDialog(app, win, f)
    await ui.waitToast(win, /Permission denied\./)
    await ui.toastClear(win); await ui.openViaDialog(app, win, join(W, 'does-not-exist.md')); await ui.waitToast(win, /File not found\./)
    await ui.toastClear(win); await ui.openViaDialog(app, win, W); await ui.waitToast(win, /folder, not a file/)
    await ui.openViaDialog(app, win, granted); await waitFor(async () => (await ui.activeTitle(win)) === 'granted.md', { what: 'open after errors' })
    allowRead(f)
}, { smoke: true })
const ro = join(W, 'readonly.md'); writeFileSync(ro, 'ro\n'); setRO(ro)
await check('ERR-3', 'errors', 'Save to a read-only file toasts "Permission denied.", keeps typed text and the dirty mark', async () => {
    await ui.openViaDialog(app, win, ro); await waitFor(async () => (await ui.activeTitle(win)) === 'readonly.md', { what: 'ro open' })
    await sleep(400); await ui.toastClear(win); await ui.typeAtEnd(win, 'KEEPME'); await win.keyboard.press('Control+s')
    await ui.waitToast(win, /Permission denied\./)
    assert((await ui.tabsInfo(win)).find(t => t.active).dirty, 'dirty mark cleared')
    assert((await ui.editorText(win)).includes('KEEPME'), 'typed text lost')
    eq(readFileSync(ro, 'utf8'), 'ro\n')
}, { smoke: true })
await check('ERR-4', 'errors', 'long error toast stays inside a narrow window', async () => {
    const long = join(W, 'r'.repeat(150) + '.md'); writeFileSync(long, 'ro\n'); setRO(long)
    await ui.openViaDialog(app, win, long); await sleep(600)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => /index\.html/.test(w.webContents.getURL())).setSize(480, 640)); await sleep(500)
    await ui.toastClear(win); await ui.typeAtEnd(win, 'z'); await win.keyboard.press('Control+s')
    await ui.waitToast(win, /Permission denied/)
    await sleep(500)
    const box = await win.evaluate(() => { const t = [...document.querySelectorAll('[class*=toast]')].find(e => e.innerText); const r = t.getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth, sw: t.scrollWidth, cw: t.clientWidth } })
    assert(box.l >= 0 && box.r <= box.w + 0.5, 'toast outside window ' + JSON.stringify(box))
    assert(box.sw <= box.cw + 1, 'toast text clipped ' + JSON.stringify(box))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => /index\.html/.test(w.webContents.getURL())).setSize(1200, 800))
})

// a failed ERR-4 leaves the window narrow (400px) and later drops land outside it: always restore
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => /index\.html/.test(w.webContents.getURL())).setSize(1200, 800)); await sleep(400)
// recent
await check('RECENT-1', 'recent', 'opened files are listed under File > Recent', async () => {
    await ui.openRecentMenu(win)
    const t = await win.evaluate(() => document.body.innerText)
    assert(t.includes('granted.md') && t.includes('crlf-bom.md'), 'recent list missing entries')
    await win.keyboard.press('Escape'); await win.mouse.click(600, 785)
})
await check('RECENT-2', 'recent', 'recent entry whose file is gone: confirm dialog; Cancel drops it, Locate opens the picker', async () => {
    const gone = join(W, 'gone-soon.md'); writeFileSync(gone, 'bye\n')
    await ui.openViaDialog(app, win, gone); await waitFor(async () => (await ui.activeTitle(win)) === 'gone-soon.md', { what: 'open' })
    await win.keyboard.press('Control+w'); await sleep(400); rmSync(gone)
    const openRecent = async () => { await ui.openRecent(win, 'gone-soon.md') }
    await openRecent()
    await waitFor(() => win.getByText(/Pick a new location/).count(), { what: 'locate confirm' })
    await win.getByRole('button', { name: 'Cancel' }).click(); await sleep(400)
    await ui.openRecentMenu(win)
    assert(!(await win.evaluate(() => document.body.innerText)).includes('gone-soon.md'), 'entry still in Recent after Cancel')
    await win.keyboard.press('Escape'); await win.mouse.click(600, 785)
    assert(/read: missing .*gone-soon\.md/.test(logOf(U1)), 'no read: missing log')
})
await check('RECENT-4', 'recent', 'Locate... on the missing-file confirm opens the file picker', async () => {
    const gone = join(W, 'gone-two.md'); writeFileSync(gone, 'bye2\n')
    await ui.openViaDialog(app, win, gone); await waitFor(async () => (await ui.activeTitle(win)) === 'gone-two.md', { what: 'open' })
    await win.keyboard.press('Control+w'); await sleep(400); rmSync(gone)
    await app.evaluate(({ dialog }) => { globalThis.__picker = 0; dialog.showOpenDialog = async () => { globalThis.__picker++; return { canceled: true, filePaths: [] } } })
    await ui.openRecent(win, 'gone-two.md')
    await waitFor(() => win.getByText(/Pick a new location/).count(), { what: 'locate confirm' })
    assert(await app.evaluate(() => globalThis.__picker) === 0, 'picker opened before the user confirmed')
    await win.getByRole('button', { name: /Locate/ }).click()
    await waitFor(() => app.evaluate(() => globalThis.__picker >= 1), { what: 'picker after Locate' })
})
await check('RECENT-3', 'recent', 'recent entry that now fails with a permission error shows the reason and keeps the entry', async () => {
    const f = join(W, 'perm-later.md'); writeFileSync(f, 'p\n')
    await ui.openViaDialog(app, win, f); await waitFor(async () => (await ui.activeTitle(win)) === 'perm-later.md', { what: 'open' })
    await win.keyboard.press('Control+w'); await sleep(400); denyRead(f)
    await ui.toastClear(win)
    await ui.openRecent(win, 'perm-later.md')
    try { await ui.waitToast(win, /Permission denied/) } catch (e) { await win.keyboard.press('Escape'); await win.mouse.click(600, 785); allowRead(f); throw e }
    await ui.openRecentMenu(win)
    assert((await win.evaluate(() => document.body.innerText)).includes('perm-later.md'), 'entry was dropped')
    await win.keyboard.press('Escape'); await win.mouse.click(600, 785); allowRead(f)
})

// drag and drop
const dropA = join(W, 'dropped-a.md'); writeFileSync(dropA, 'dropped A body\r\nline2\r\n')
const dropB = join(W, 'dropped-b.md'); writeFileSync(dropB, 'dropped B body\n')
await check('DND-1', 'drag-drop', 'real file drop (CDP drag with native path) opens a tab, does not paste into the current tab, adds Recent, grants Save', async () => {
    const before = await ui.tabsInfo(win); const prevText = await ui.editorText(win)
    await win.evaluate(() => { window.__dropSeen = 'no drop event'; window.addEventListener('drop', (e) => { window.__dropSeen = { types: [...e.dataTransfer.types], files: e.dataTransfer.files.length, names: [...e.dataTransfer.files].map(f => f.name) } }, true) })
    await ui.dropFiles(win, [dropA])
    try { await waitFor(async () => (await ui.activeTitle(win)) === 'dropped-a.md', { what: 'dropped tab' }) } catch (e) { throw new Error(`${e.message}; titles=${JSON.stringify((await ui.tabsInfo(win)).map(t => t.title.slice(0, 12)))} dialog=${JSON.stringify(await ui.dialogText(win))} toast=${JSON.stringify(await ui.toastText(win))} dropEvent=${JSON.stringify(await win.evaluate(() => window.__dropSeen))} focus=${JSON.stringify(await win.evaluate(() => [document.hasFocus(), document.activeElement?.className?.slice?.(0, 30)]))} log=${JSON.stringify(logOf(U1).split('\n').filter(l => /drop|denied/i.test(l)).slice(-3))}`) }
    assert((await ui.editorText(win)).includes('dropped A body'), 'content missing')
    const titles = (ts) => ts.map(t => t.title).sort(); const after = titles(await ui.tabsInfo(win)); const exp = titles([...before, { title: 'dropped-a.md' }])
    eq(after, exp, 'tab titles after the drop')
    assert(!prevText.includes('dropped A body'))
    assert((await ui.status(win)).includes('CRLF'), 'status EOL for dropped CRLF file')
    assert(/open: dropped .*dropped-a\.md/.test(logOf(U1)), 'no open: dropped log')
    await ui.openRecentMenu(win)
    assert((await win.evaluate(() => document.body.innerText)).includes('dropped-a.md'), 'not in Recent')
    await win.keyboard.press('Escape'); await win.mouse.click(600, 785)
    await ui.stubSave(app, join(W, 'x.md')); await ui.typeAtEnd(win, 'Q'); await win.keyboard.press('Control+s')
    await waitFor(() => readFileSync(dropA, 'utf8').endsWith('Q'), { what: 'dropped file saved in place' })
    eq(await ui.saveCalls(app), 0)
    return 'OS drop simulated via CDP Input.dispatchDragEvent with file paths (real File objects with native paths)'
}, { smoke: true })
const dropC = join(W, 'dropped-c.md'); writeFileSync(dropC, 'dropped C body\n')
await check('DND-2', 'drag-drop', 'dropping two not-yet-open files opens two tabs; dropping an already-open file adds no tab and focuses it; dropping a binary toasts "Not a text file."', async () => {
    const before = await ui.tabsInfo(win)
    assert(!before.some(t => t.title === 'dropped-b.md' || t.title === 'dropped-c.md'), 'precondition: drop targets already open: ' + before.map(t => t.title).join(','))
    await ui.dropFiles(win, [dropB, dropC]); await sleep(1200)
    const mid = await ui.tabsInfo(win)
    eq(mid.length, before.length + 2, 'tab count after 2-file drop (open tabs before: ' + before.map(t => t.title).join(',') + ')')
    // already-open file (v1.4.1 dedupe): no new tab, existing one is focused
    await win.locator('[class*=tabsList] > div', { hasText: 'dropped-b.md' }).click(); await sleep(300)
    await ui.dropFiles(win, [dropC]); await sleep(1200)
    eq((await ui.tabsInfo(win)).length, mid.length, 'tab count after dropping an already-open file')
    eq(await ui.activeTitle(win), 'dropped-c.md', 'already-open dropped file not focused')
    await ui.toastClear(win); await ui.dropFiles(win, [binf]); await ui.waitToast(win, /Not a text file/)
})
await check('DND-3', 'drag-drop', 'dropping TEXT (not a file) inserts at the caret and opens no tab', async () => {
    const before = (await ui.tabsInfo(win)).length
    await ui.focusEditor(win)
    const cdp = await win.context().newCDPSession(win)
    const data = { items: [{ mimeType: 'text/plain', data: 'DROPPED-TEXT-123' }], files: [], dragOperationsMask: 1 }
    const box = await ed().boundingBox()
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: box.x + 40, y: box.y + 10, data })
    await sleep(500)
    eq((await ui.tabsInfo(win)).length, before, 'a tab opened for a text drop')
    assert((await ui.editorText(win)).includes('DROPPED-TEXT-123'), 'text not inserted')
})

// tabs
await check('TAB-1', 'tabs', 'many tabs scroll inside the list; the + button stays visible and unobstructed', async () => {
    for (let i = 0; i < 30; i++) await win.keyboard.press('Control+n')
    await sleep(600)
    const r = await win.evaluate(() => {
        const list = document.querySelector('[class*=tabsList]'); const b = document.querySelector('[title^="New Tab"]'); const br = b.getBoundingClientRect()
        const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2)
        const wcoR = navigator.windowControlsOverlay.getTitlebarAreaRect(); return { scrolls: list.scrollWidth > list.clientWidth, visible: br.left >= 0 && br.right <= wcoR.right && br.width > 0, hit: !!hit?.closest('[title^="New Tab"]'), listRight: list.getBoundingClientRect().right, btnLeft: br.left }
    })
    assert(r.scrolls, 'tab list does not scroll with 30+ tabs'); assert(r.visible, '+ button out of view'); assert(r.hit, '+ button covered'); assert(r.listRight <= r.btnLeft + 1, 'tabs overlap +')
    await win.screenshot({ path: join(here, '../../Docs/internal/e2e/shots', `win-many-tabs.jpg`) })
})

    await check('LOG-2', 'log', 'no file content reaches main.log (E2)', async () => {
        const t = logOf(U1)
        for (const needle of ['granted original', 'added line', 'KEEPME', 'dropped A body', 'brand new', 'DROPPED-TEXT-123']) assert(!t.includes(needle), 'log contains file content: ' + needle)
    }, { smoke: true })
    await check('LOG-3', 'log', 'every [error] line in main.log is explained by a deliberate action or the update check (E1)', async () => {
        const errs = logOf(U1).split('\n').filter(l => /\[error\]/.test(l))
        const odd = errs.filter(l => !/read-file|read-file-content|save-file|Electron open error|Failed to open|Failed to save|Not a text file|Permission denied|EACCES|File not found|ENOENT|folder|EISDIR|Unauthorized|unauthorized|Access denied|Auto ?Updater|update|Update|No published versions|Could not (open|save)|Running the JavaScript URL violates|\[renderer\] Failed to load resource/.test(l))
        assert(odd.length === 0, 'unexplained [error] lines: ' + odd.slice(0, 3).join(' || '))
        return errs.length + ' error lines, all explained'
    })
    await check('UPD-1', 'log', 'the startup update check does not fail on a missing app-update.yml (INST-9); any remaining update lines are listed', async () => {
        const t = logOf(U1); assert(!/app-update\.yml/.test(t), 'app-update.yml error in the log: ' + (t.match(/.*app-update\.yml.*/) || [''])[0].slice(0, 160))
        const upd = t.split('\n').filter(l => /updat/i.test(l) && /error|warn/i.test(l)); return upd.length ? 'update lines: ' + upd.slice(0, 2).join(' || ').slice(0, 300) : 'no update warnings or errors'
    })
    await check('LOG-4', 'log', 'authorized-paths.json lists only files opened/saved/dropped in the run (+ the seeded dir/file); no stray folders (E3)', async () => {
        const g = JSON.parse(readFileSync(join(U1, 'authorized-paths.json'), 'utf8')).map(e => e.path ?? e)
        assert(Array.isArray(g) && g.length > 5, 'grants: ' + JSON.stringify(g))
        // W itself is granted because ERR-2 makes the STUBBED picker return a directory; the real openFile dialog cannot. (read-file grants before it stats.)
        const stray = g.filter(p => ![granted, gdir, swapped, W, join(linkdir, 'n.md')].includes(p) && !/[\\/]CaseFile\.md$/i.test(p) && p !== '\\\\host.lan\\Data\\nf-unc-test.md' && (!p.startsWith(W) || (existsSync(p) && statSync(p).isDirectory())))
        assert(stray.length === 0, 'unexpected grants: ' + stray.join(', ')); assert(!g.some(p => p.startsWith('/etc')), 'grant for /etc')
        return g.length + ' grants'
    })
    await win.screenshot({ path: join(shots, `win-core.jpg`) }).catch(() => {})
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('core', e) } finally { await reap('core') } // end core
if (want('core') || want('nav')) try {
// A cancelled navigation leaves Playwright 'waiting for navigation', so this runs in its own throwaway launch.
{
    const Un = tmp('nf-un-'); cleanup.push(Un)
    const r = await L(Un)
    await check('SEC-6b', 'security', 'will-navigate to a foreign https origin is cancelled and sent to the OS browser', async () => {
        await r.app.evaluate(({ shell }) => { globalThis.__ext = []; shell.openExternal = async (u) => { globalThis.__ext.push(u) } })
        r.win.evaluate(() => { location.href = 'https://example.org/nav' }).catch(() => {})
        await waitFor(async () => openedUrl((await r.app.evaluate(() => globalThis.__ext)), 'https://example.org/nav'), { what: 'openExternal for navigation' })
        assert(/index\.html/.test(r.win.url()), 'page navigated away: ' + r.win.url())
    })
    await r.app.close().catch(() => {})
}
} catch (e) { await scenarioCrashed('core', e) } finally { await reap('core') }

// ---------------------------------------------------------------- scenario: live preview
const walk = (d, out = []) => { for (const n of readdirSync(d, { withFileTypes: true })) { const f = join(d, n.name); n.isDirectory() ? walk(f, out) : out.push(f) } return out }
if (want('lp')) try {
    const Ulp = tmp('nf-lp-u-'), Wlp = tmp('nf-lp-w-'); cleanup.push(Ulp, Wlp)
    const { app, win } = await L(Ulp)
    const doc = async (name, text) => {
        const f = join(Wlp, name + '.md'); writeFileSync(f, text)
        await ui.openViaDialog(app, win, f)
        await waitFor(async () => (await ui.activeTitle(win)) === name + '.md', { what: 'tab ' + name })
        await sleep(900)
        return f
    }
    const lines = () => win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map(l => l.innerText))
    const imgs = () => win.evaluate(() => [...document.querySelectorAll('.cm-content img.cm-image')].map(i => ({ src: i.getAttribute('src').slice(0, 60), nw: i.naturalWidth, inA: !!i.closest('a') })))

    await check('LP-1', 'live preview', 'closed ATX heading hides trailing ##; setext underlines (=== / ---) hidden', async () => {
        await doc('atx', 'first\n\n## Closed ATX ##\n\nSetext One\n===\n\nSetext Two\n---\n\nend\n')
        const l = await lines()
        assert(l.includes('Closed ATX'), 'ATX line: ' + JSON.stringify(l))
        assert(l.includes('Setext One') && l.includes('Setext Two'), 'setext titles missing')
        assert(!l.some(x => /^(===|---|#)/.test(x.trim())), 'raw marker visible: ' + JSON.stringify(l))
    }, { smoke: true })
    await check('LP-2', 'live preview', 'markdown inside ```markdown / ```md fences stays raw', async () => {
        await doc('fence', 'first\n\n```markdown\n# not a heading\n**not bold**\n```\n\n```md\n## also raw\n```\n\nend\n')
        const l = await lines()
        assert(l.includes('# not a heading') && l.includes('**not bold**') && l.includes('## also raw'), JSON.stringify(l))
    })
    await check('LP-3', 'live preview', 'backslash escapes and HTML entities render as the literal character; <autolink> hides angle brackets', async () => {
        await doc('esc', 'first\n\n\\*lit\\* &amp; &#39; &lt;\n\n<https://example.com/auto>\n\nend\n')
        const t = (await lines()).join('\n')
        assert(t.includes("*lit* & ' <"), 'escapes/entities: ' + JSON.stringify(t))
        assert(t.includes('https://example.com/auto') && !t.includes('<https'), 'autolink brackets: ' + JSON.stringify(t))
    }, { smoke: true })
    await check('LP-4', 'live preview', 'titled image ![a](url "title") loads (title stripped); ref image, linked image [![a](img)](url), ref + inline image on one line all render', async () => {
        await doc('imgs', `first\n\n![titled](${PNG} "the title")\n\n![ref img][pic]\n\n[pic]: ${PNG}\n\n[![badge](${PNG})](https://example.com/x)\n\n![r][pic] ![i](${PNG})\n\nend\n`)
        const im = await imgs()
        assert(im.length >= 5, `expected >=5 rendered images, got ${im.length}: ` + JSON.stringify(im))
        assert(im.every(i => i.nw > 0), 'an image failed to load: ' + JSON.stringify(im))
    })
    await check('LP-4b', 'live preview', '[![alt](img)](url) is a clickable image: Ctrl+click opens the URL externally (a plain [text](url) link is the control)', async () => {
        await doc('badge', `first\n\n[plain](https://example.com/plain)\n\n[![badge](${BIG})](https://example.com/x)\n\nend\n`)
        await app.evaluate(({ shell }) => { globalThis.__ext = []; shell.openExternal = async (u) => { globalThis.__ext.push(u) } })
        await win.locator('.cm-content a.cm-link').first().click({ modifiers: ['Control'] }); await sleep(700)
        assert(openedUrl((await app.evaluate(() => globalThis.__ext)), 'https://example.com/plain'), 'CONTROL failed: Ctrl+click on a plain link opened nothing, so this check proves nothing')
        await win.locator('.cm-content img.cm-image').first().click({ modifiers: ['Control'] }); await sleep(700)
        const ext = await app.evaluate(() => globalThis.__ext)
        assert(openedUrl(ext, 'https://example.com/x'), 'Ctrl+click on the linked image opened: ' + JSON.stringify(ext))
    })
    await check('LP-4c', 'live preview', 'linked-image click handling: reference form opens its URL; a bare image, a plain click, and unsafe schemes (javascript:, file:) open nothing', async () => {
        await doc('badge2', `first\n\n[![r][pic]][site]\n\n![bare](${BIG})\n\n[![j](${BIG})](javascript:alert(1))\n\n[![f](${BIG})](file:///C:/Windows/win.ini)\n\n[pic]: ${BIG}\n[site]: https://example.com/ref\n\nend\n`)
        await app.evaluate(({ shell }) => { globalThis.__ext = []; shell.openExternal = async (u) => { globalThis.__ext.push(u) } })
        const ims = win.locator('.cm-content img.cm-image'); eq(await ims.count(), 4, 'image count')
        await ims.nth(0).click({ modifiers: ['Control'] }); await sleep(600)
        eq(await app.evaluate(() => globalThis.__ext), ['https://example.com/ref'], 'reference-form linked image')
        for (const i of [1, 2, 3]) { await ims.nth(i).click({ modifiers: ['Control'] }); await sleep(400) }
        await ims.nth(0).click(); await sleep(400)
        eq(await app.evaluate(() => globalThis.__ext), ['https://example.com/ref'], 'something else opened')
    })
    await check('LP-5', 'live preview', 'tables honour :-- / :-: / --: alignment, \\| is a literal pipe, table inside a blockquote renders; titled link in a cell is clean', async () => {
        await doc('tbl', 'first\n\n| L | C | R |\n|:--|:-:|--:|\n| a | b | c |\n| x \\| y | [lk](https://example.com "tt") | 3 |\n\n> | q1 | q2 |\n> |---|---|\n> | 1 | 2 |\n\nend\n')
        const r = await win.evaluate(() => {
            const tabs = [...document.querySelectorAll('.cm-content .cm-table-widget table')]
            const t = tabs[0]
            return { n: tabs.length, th: [...t.querySelectorAll('th')].map(e => e.className), td: [...t.querySelectorAll('tbody tr:last-child td')].map(e => e.innerText + '|' + e.className),
                href: t.querySelector('a')?.getAttribute('href') }
        })
        eq(r.th, ['cm-align-left', 'cm-align-center', 'cm-align-right'])
        assert(r.td[0].startsWith('x | y|'), 'pipe cell: ' + r.td[0])
        eq(r.href, 'https://example.com', 'link href in cell')
        assert(r.n >= 2, 'blockquote table not rendered (tables=' + r.n + ')')
    })
    await check('LP-6', 'live preview', 'nested blockquotes get one bar per level (depth 1/2/3 classes); ordered list 1./1./1. renumbers 1./2./3.', async () => {
        await doc('quote', 'first\n\n> one\n> > two\n> > > three\n\n1. a\n1. b\n1. c\n\nend\n')
        const r = await win.evaluate(() => ({
            depth: [1, 2, 3].map(d => document.querySelectorAll('.cm-blockquote-depth-' + d).length),
            bars3: (() => { const l = [...document.querySelectorAll('.cm-blockquote-depth-3')].pop(); return l ? l.querySelectorAll('span[contenteditable=false]').length : 0 })(),
            ord: [...document.querySelectorAll('.cm-ordered-marker')].map(e => e.innerText) }))
        assert(r.depth.every(n => n > 0), 'depth classes: ' + JSON.stringify(r.depth)); assert(r.bars3 >= 3, 'bars on level-3 line: ' + r.bars3)
        eq(r.ord, ['1.', '2.', '3.'])
    })
    await check('LP-7', 'live preview', 'GFM [X] and [x] render checked, [ ] unchecked; clicking a checkbox rewrites the source to [x] (bytes after save)', async () => {
        const f = await doc('tasks', 'first\n\n- [X] upper\n- [x] lower\n- [ ] open\n\nend\n')
        const st = await win.evaluate(() => [...document.querySelectorAll('.cm-content input.cm-checkbox')].map(c => c.checked))
        eq(st, [true, true, false], 'checkbox states')
        await win.locator('.cm-content input.cm-checkbox').nth(2).click()
        await win.keyboard.press('Control+s')
        await waitFor(() => /- \[x\] open/.test(readFileSync(f, 'utf8')), { what: 'toggled source on disk' })
    })
    await check('LP-8', 'live preview', 'reference links resolve ([ref][r]); links with no definition stay literal text', async () => {
        await doc('refs', 'first\n\n[ref][r]\n\n[r]: https://example.com\n\n[t][nope] and [word]\n\nend\n')
        const r = await win.evaluate(() => ({ href: document.querySelector('.cm-content a.cm-link')?.getAttribute('href'), text: document.querySelector('.cm-content').innerText }))
        eq(r.href, 'https://example.com'); assert(r.text.includes('[t][nope] and [word]'), 'undefined refs not literal: ' + r.text)
    })
    await check('LP-9', 'live preview', 'image URL with spaces ![a](my pic.png) does not crash; editor stays usable', async () => {
        await doc('spaceimg', 'first\n\n![sp](my pic.png)\n\nend\n')
        const broken = await win.evaluate(() => !!document.querySelector('.cm-image-broken, img.cm-image'))
        await ui.typeAtEnd(win, 'ok-typed'); assert((await ui.editorText(win)).includes('ok-typed'), 'cannot type after')
        return 'renders as ' + (broken ? 'image/broken-image placeholder' : 'plain text') + ' (CommonMark treats it as literal text)'
    })
    await check('LP-10', 'live preview', 'image split across a newline ![a](\\nfoo.png) does not break the editor: new tab shows ITS text, typing goes to it', async () => {
        await doc('prev', 'PREV-DOC-MARKER\n')
        await doc('splitimg', 'first\n\n![split](\nbroken.png)\n\nSPLIT-END\n')
        const t = await ui.editorText(win)
        assert(t.includes('SPLIT-END') && !t.includes('PREV-DOC-MARKER'), 'editor still shows the previous document: ' + JSON.stringify(t.slice(0, 80)))
    })
    await check('LP-11', 'live preview', 'document > 10k chars is decorated to the very end (headings, table at the end render)', async () => {
        let body = 'intro\n\n'; for (let i = 0; i < 700; i++) body += `## Heading ${i}\n\npara ${i} with **bold** text\n\n`
        body += '| T1 | T2 |\n|---|---|\n| end1 | end2 |\n\ntheend\n'
        assert(body.length > 10000)
        await doc('long', body)
        await ui.focusEditor(win); await win.keyboard.press('Control+End'); await sleep(1200)
        const r = await win.evaluate(() => ({ t: document.querySelector('.cm-content').innerText, tables: document.querySelectorAll('.cm-table-widget').length, bold: document.querySelectorAll('.cm-content strong, .cm-content [class*=bold]').length }))
        assert(r.t.includes('para 699') || r.t.includes('theend'), 'not at the end')
        assert(!/(^|\n)##? Heading/.test(r.t), 'raw ## visible near the end of a long doc')
        assert(r.tables >= 1, 'table at the end not rendered'); assert(!r.t.includes('**bold**'), 'raw ** visible near the end')
    })
    await check('RTL-1', 'editor', 'mixed RTL/LTR caret: no more x-jumps than stock CodeMirror (+perLineTextDirection, +per-line dir) in the same Chromium, every position visited once, Shift+Arrow grows contiguously', async () => {
        await doc('rtl', 'abc שלום עולם def ghi\nשורה שניה with english\n')
        await ui.focusEditor(win); await win.keyboard.press('Control+Home'); await win.keyboard.press('Home')
        const probe = () => win.evaluate(() => { const s = getSelection(); let x = null; if (s.rangeCount) { const r = s.getRangeAt(0).cloneRange(); r.collapse(true); const q = r.getClientRects()[0] || r.getBoundingClientRect(); if (q && q.height > 0) x = q.left } return { x, col: Number(([...document.querySelector('[class*=statusBar]').children][1].innerText.match(/Col (\d+)/) || [])[1]) } })
        // Shift+Arrow: never an empty selection mid-way; length changes by one glyph per key except at the (at most 2) bidi run boundaries
        await win.keyboard.press('Home'); const lens = []
        for (let i = 0; i < 12; i++) { await win.keyboard.press('Shift+ArrowRight'); lens.push(await win.evaluate(() => window.getSelection().toString().length)) }
        const big = lens.filter((l, i) => Math.abs(l - (i ? lens[i - 1] : 0)) > 1).length
        assert(lens.every(l => l > 0) && big <= 2, `selection growth ${lens.join(',')} (${big} jumps)`)
        await win.keyboard.press('ArrowRight')
        await win.keyboard.press('Home')
        const app_ = []; for (let i = 0; i < 22; i++) { app_.push(await probe()); await win.keyboard.press('ArrowRight') }
        const ctl = {}; for (const m of ['stock', 'perline', 'perline-dir']) ctl[m] = await stockCaretSequence(app, m)
        const jumps = (seq) => seq.slice(1).filter((o, i) => Math.abs(o.x - seq[i].x) > 40).length   // > ~4 glyphs in one key press
        const ctlJumps = Object.fromEntries(Object.entries(ctl).map(([k, v]) => [k, jumps(v)]))
        assert(new Set(Object.values(ctlJumps)).size === 1, 'controls disagree: ' + JSON.stringify(ctlJumps))
        const note = `caret x-jumps (>40px per key): app ${jumps(app_)} vs stock CodeMirror ${ctlJumps['perline-dir']} (stock, +perLineTextDirection, +per-line dir all agree). app cols ${app_.map(o => o.col).join(',')}; stock heads ${ctl['perline-dir'].map(o => o.head).join(',')}. The app orders positions visually, stock logically, so the sequences are NOT identical; both jump at the two bidi run boundaries (upstream CodeMirror/Chromium limitation)`
        assert(jumps(app_) <= ctlJumps['perline-dir'], 'app jumps more than stock CodeMirror. ' + note)
        assert(new Set(app_.map(o => o.col)).size >= 20, 'caret skipped positions: ' + app_.map(o => o.col))
        return note
    })
    await check('LP-12', 'security', 'Ctrl+click on [x](file:///C:/Windows/win.ini) opens nothing (unsafe scheme blocked) and logs it (C4)', async () => {
        await doc('badlink', 'first\n\n[x](file:///C:/Windows/win.ini) [j](javascript:alert(1)) [ok](https://example.com/ok)\n\nend\n')
        await app.evaluate(({ shell }) => { globalThis.__ext = []; shell.openExternal = async (u) => { globalThis.__ext.push(u) } })
        const wins0 = (await ui.mainWindows(app)).length
        const links = win.locator('.cm-content a.cm-link')
        for (let i = 0; i < await links.count(); i++) { await links.nth(i).click({ modifiers: ['Control'] }); await sleep(400) }
        const ext = await app.evaluate(() => globalThis.__ext)
        assert(openedUrl(ext, 'https://example.com/ok'), 'CONTROL: https link did not open: ' + JSON.stringify(ext))
        assert(!ext.some(u => /^(file|javascript):/.test(u)), 'unsafe URL opened: ' + JSON.stringify(ext)); eq((await ui.mainWindows(app)).length, wins0, 'window opened')
    })
    await check('EXPORT-1', 'export', 'File > Export to HTML and Export to PDF write real files (save dialog stubbed)', async () => {
        await doc('exp', 'first\n\n# Export Title\n\nbody **bold** text\n')
        for (const [label, ext, test] of [['Export to HTML', 'html', (b) => /<h1[^>]*>Export Title/.test(b.toString('utf8')) && /<strong>bold/.test(b.toString('utf8'))], ['Export to PDF', 'pdf', (b) => b.subarray(0, 5).toString('latin1') === '%PDF-']]) {
            const dst = join(Wlp, 'out.' + ext); await ui.stubSave(app, dst)
            await win.getByText('File', { exact: true }).first().click(); await win.getByText(label, { exact: true }).click()
            await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 20000, what: label + ' file' })
            assert(test(readFileSync(dst)), label + ' content wrong: ' + readFileSync(dst).subarray(0, 60).toString('latin1'))
        }
        return 'native print dialog (Ctrl+P) is not automatable; window.print wiring checked in PRINT-1'
    })
    await check('PRINT-1', 'export', 'Ctrl+P calls window.print()', async () => {
        await win.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++ } })
        await ui.focusEditor(win); await win.keyboard.press('Control+p'); await sleep(500)
        assert(await win.evaluate(() => window.__printed) >= 1, 'window.print not called')
    })
    const perf = async (name, lines) => {
        const big = join(Wlp, name + '.md'); writeFileSync(big, lines.join('\n') + '\n')
        const t0 = Date.now(); await ui.openViaDialog(app, win, big)
        await waitFor(async () => (await ui.activeTitle(win)) === name + '.md', { timeout: 30000, what: name + ' tab' })
        await win.locator('.cm-content').click({ timeout: 60000 }); const clickMs = Date.now() - t0
        await win.keyboard.press('Control+End'); await sleep(800)
        const lat = []
        for (const ch of 'typing near the end now') { const t = Date.now(); await win.keyboard.type(ch); await win.evaluate(() => new Promise(r => requestAnimationFrame(() => r()))); lat.push(Date.now() - t) }
        const sorted = [...lat].sort((a, b) => a - b)
        return { size: statSync(big).size, clickMs, median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1), avg: Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) }
    }
    const perfErrs0 = pageErrors.length
    let plainMedian = 0
    await check('PERF-1', 'perf', '1.3 MB plain markdown file opens in a few seconds; typing near the end stays responsive (B11)', async () => {
        const r = await perf('large-plain', Array.from({ length: 16500 }, (_, i) => (i % 40 === 0 ? `## Section ${i}` : `line ${i} - lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor`)))
        plainMedian = r.median
        assert(r.clickMs < 8000, 'open + first click took ' + r.clickMs + 'ms'); assert(r.median < 250 && r.max < 1500, `typing latency median ${r.median}ms max ${r.max}ms`)
        return `${r.size} bytes, interactive after ${r.clickMs}ms, typing median ${r.median}ms max ${r.max}ms (software-rendered Xephyr)`
    })
    const dense = (n, gap) => Array.from({ length: n }, (_, i) => (gap && i % gap === gap - 1 ? '' : `line ${i} - lorem ipsum dolor sit amet, **bold** and a [link](https://example.com/${i})`))
    // PERF-2 guards the fastLinkEnd fix (c4afbda). Before it: typing median ~2.4 s on the single-paragraph file (70x the plain file).
    // Two shapes: realistic paragraphs (must be near-plain) and one 1.3 MB paragraph (the quadratic LinkEnd case).
    // Medians over 23 keystrokes, with a threshold relative to the plain-file median measured in the same run so
    // slow software rendering scales both; absolute caps stay well under the old 2.4 s.
    await check('PERF-2a', 'perf', '1.3 MB of bold+link lines WITH paragraph breaks (every 8th line blank): typing median close to the plain file', async () => {
        const r = await perf('large-dense-paras', dense(14500, 8))
        const cap = Math.max(300, plainMedian * 8)
        assert(r.median < cap, `typing median ${r.median}ms (cap ${cap}ms = max(300, 8 x plain median ${plainMedian}ms)); max ${r.max}ms, open+click ${r.clickMs}ms`)
        return `${r.size} bytes, median ${r.median}ms, plain median ${plainMedian}ms`
    })
    await check('PERF-2', 'perf', '1.3 MB single paragraph, bold + link on every line (no blank lines): typing median stays far below the pre-fix level', async () => {
        const r = await perf('large-dense', dense(14500, 0))
        // Pre-fix in this same environment: median ~2400 ms and ~70x the plain-file median. Post-fix author figure ~500 ms;
        // measured here ~1.7 s (software-rendered Xephyr is slow, and noisy), i.e. ~20x plain. Guard: ratio < 40x plain AND < 2.0 s absolute.
        const ratio = r.median / Math.max(plainMedian, 1)
        assert(r.median < 2000 && ratio < 40, `typing median ${r.median}ms = ${ratio.toFixed(1)}x the plain-file median ${plainMedian}ms (limits: <2000ms and <40x; pre-fix ~2400ms / ~70x); max ${r.max}ms, open+click ${r.clickMs}ms`)
        return `${r.size} bytes, median ${r.median}ms (${ratio.toFixed(1)}x plain ${plainMedian}ms), max ${r.max}ms, open+click ${r.clickMs}ms`
    })
    // B1: opening each big doc switches tab from a tab scrolled to the end (Control+End) and then clicks. The stale scrollTop made CM's measure loop
    // fail and the click threw "TypeError: Cannot read properties of null (reading 'length')" in scanTile. Editor must reset scrollTop on tab switch.
    await check('PERF-2c', 'perf', 'no page errors (CM scanTile TypeError) while clicking in the large docs right after a tab switch from a tab scrolled to the bottom', async () => {
        const pe = pageErrors.slice(perfErrs0); assert(pe.length === 0, 'page errors: ' + JSON.stringify(pe.slice(0, 3)))
        return 'no page errors through PERF-1 / PERF-2a / PERF-2'
    })
    await win.screenshot({ path: join(shots, `win-live-preview.jpg`) }).catch(() => {})
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('lp', e) } finally { await reap('lp') }

// ---------------------------------------------------------------- scenario: math rendering (F1, Docs/internal/math-spec.md)
// Only the packaged build proves the lazy MathJax chunk and the runtime font ranges load from app.asar.
if (want('math')) try {
    const Um = tmp('nf-m-u-'), Wm = tmp('nf-m-w-'); cleanup.push(Um, Wm)
    const { app, win } = await L(Um)
    const consoleMsgs = []
    win.on('console', m => consoleMsgs.push(`[${m.type()}] ${m.text()}`.slice(0, 300)))
    const errs0 = pageErrors.length
    const f = join(Wm, 'math.md')
    writeFileSync(f, 'first\n\nInline $x^2$ here.\n\n$$\n\\frac{a}{b}\n$$\n\nReal $\\mathbb{R}$ line.\n\nשלום $a+b$ עולם\n\ncosts $5 and $10\n\nend\n')
    await ui.openViaDialog(app, win, f)
    await waitFor(async () => (await ui.activeTitle(win)) === 'math.md', { what: 'tab math.md' })
    const lineOf = (text) => win.locator('.cm-content .cm-line', { hasText: text })
    const lineText = async (text) => await lineOf(text).first().innerText()
    // caret to the very start of the "Inline" line: Ctrl+Home, two lines down (blank line between), Home
    const caretInlineStart = async () => { await ui.focusEditor(win); await win.keyboard.press('Control+Home'); await win.keyboard.press('ArrowDown'); await win.keyboard.press('ArrowDown'); await win.keyboard.press('Home') }

    await check('MATH-1', 'math', 'inline $x^2$, a $$ block and $\\mathbb{R}$ (lazy font range) render as svg with paths, no error, no page errors, no "font range" console error', async () => {
        await waitFor(() => win.evaluate(() => document.querySelectorAll('.cm-math-inline').length >= 3 && document.querySelectorAll('.cm-math-block').length >= 1 && !document.querySelector('.cm-math-loading')), { timeout: 60000, what: 'math widgets rendered (MathJax chunk + font range)' })
        const r = await win.evaluate(() => [...document.querySelectorAll('.cm-math')].map(w => ({ cls: w.className, svgs: w.querySelectorAll('svg').length, paths: w.querySelectorAll('svg path').length, err: !!w.querySelector('[data-mjx-error]') || !!w.closest('[data-mjx-error]') })))
        assert(r.length >= 4, 'expected >= 4 math widgets (x^2, block, R, a+b), got ' + JSON.stringify(r))
        for (const w of r) { assert(w.svgs >= 1 && w.paths >= 1, 'widget without svg paths: ' + JSON.stringify(w)); assert(!w.err, 'data-mjx-error in widget: ' + JSON.stringify(w)) }
        assert(r.some(w => /cm-math-block/.test(w.cls)), 'no block widget')
        // \mathbb{R} specifically: its widget is the one on the "Real ... line." row
        const real = await win.evaluate(() => { const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /Real/.test(x.innerText)); const s = l?.querySelector('.cm-math-inline svg'); return { has: !!s, paths: s ? s.querySelectorAll('path').length : 0, err: !!l?.querySelector('[data-mjx-error]') } })
        assert(real.has && real.paths >= 1 && !real.err, '\\mathbb{R} not rendered: ' + JSON.stringify(real))
        const bad = consoleMsgs.filter(m => /font range|not bundled|mathjax/i.test(m))
        assert(bad.length === 0, 'console: ' + JSON.stringify(bad.slice(0, 3)))
        const pe = pageErrors.slice(errs0); assert(pe.length === 0, 'page errors: ' + JSON.stringify(pe.slice(0, 3)))
        await win.screenshot({ path: join(shots, `${target}-math.png`) }).catch(() => {})
    })
    await check('MATH-2', 'math', 'caret into $x^2$ shows raw TeX (no widget on that line); caret out renders the svg again', async () => {
        await caretInlineStart(); for (let i = 0; i < 7; i++) await win.keyboard.press('ArrowRight')   // offset 7 = touching the opening $ = inside
        await waitFor(async () => (await lineText('Inline')).includes('$x^2$'), { what: 'raw $x^2$ with caret inside' })
        eq(await lineOf('Inline').first().locator('.cm-math-inline').count(), 0, 'widget still shown with caret inside')
        await win.keyboard.press('Control+End')
        await waitFor(async () => (await lineOf('Inline').first().locator('.cm-math-inline svg path').count()) > 0, { what: 'svg again after caret left' })
        assert(!(await lineText('Inline')).includes('$x^2$'), 'raw TeX still visible with caret outside')
    })
    await check('MATH-3', 'math', 'clicking a rendered formula opens its TeX (raw $x^2$ shown, widget gone)', async () => {
        await ui.focusEditor(win)   // caret at doc end, all formulas rendered
        await waitFor(async () => (await lineOf('Inline').first().locator('.cm-math-inline svg').count()) > 0, { what: 'inline widget present' })
        await lineOf('Inline').first().locator('.cm-math-inline').click()
        await waitFor(async () => (await lineText('Inline')).includes('$x^2$'), { what: 'raw TeX after clicking the widget' })
        eq(await lineOf('Inline').first().locator('.cm-math-inline').count(), 0, 'widget still shown after click')
    })
    await check('MATH-4', 'math', 'Hebrew line with $a+b$: widget is dir=ltr and the Hebrew words stay intact', async () => {
        await ui.focusEditor(win)   // caret back to doc end (outside every formula)
        await waitFor(async () => (await lineOf('שלום').first().locator('.cm-math-inline svg path').count()) > 0, { what: 'Hebrew-line widget rendered' })
        const r = await win.evaluate(() => { const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /שלום/.test(x.innerText)); const w = l.querySelector('.cm-math-inline'); return { dir: w.getAttribute('dir'), text: l.innerText } })
        eq(r.dir, 'ltr', 'widget dir')
        assert(r.text.includes('שלום') && r.text.includes('עולם'), 'Hebrew text lost: ' + JSON.stringify(r.text))
        assert(r.text.indexOf('שלום') < r.text.indexOf('עולם'), 'Hebrew word order changed: ' + JSON.stringify(r.text))
        assert(!r.text.includes('$a+b$'), 'raw TeX visible with caret outside')
    })
    await check('MATH-5', 'math', 'File > Export to HTML writes the math as svg and no TeX source (\\frac)', async () => {
        const dst = join(Wm, 'math-out.html'); await ui.stubSave(app, dst)
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to HTML', { exact: true }).click()
        await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 60000, what: 'Export to HTML file' })
        const h = readFileSync(dst, 'utf8')
        const n = h.split('<svg').length - 1
        assert(n >= 4, 'expected >= 4 <svg (x^2, block, R, a+b), got ' + n)
        assert(!h.includes('\\frac'), 'TeX source \\frac leaked into the export')
        assert(!h.includes('$x^2$') && !h.includes('data-mjx-error'), 'raw inline TeX or an error leaked into the export')
        assert(h.includes('costs $5 and $10'), 'non-math dollars were altered in the export')
        assert(!/<script|<foreignObject/i.test(h), 'script/foreignObject in export')
    })
    await check('MATH-6', 'math', '"costs $5 and $10" stays plain text (no widget, text unchanged)', async () => {
        const r = await win.evaluate(() => { const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /costs/.test(x.innerText)); return { text: l.innerText, math: l.querySelectorAll('.cm-math').length } })
        eq(r.text, 'costs $5 and $10'); eq(r.math, 0, 'widgets on the dollar line')
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('math', e) } finally { await reap('math') }

// ---------------------------------------------------------------- scenario: footnotes (F2, Docs/internal/footnotes-spec.md)
// Real hover / Ctrl+click / the export path: what jsdom cannot cover. The doc is opened from a file (typing `[^` would hit bracket auto-close).
if (want('footnotes')) try {
    const Uf = tmp('nf-fn-u-'), Wf = tmp('nf-fn-w-'); cleanup.push(Uf, Wf)
    const { app, win } = await L(Uf)
    const errs0 = pageErrors.length
    const consoleErrs = []
    win.on('console', m => { if (m.type() === 'error') consoleErrs.push(m.text().slice(0, 300)) })
    const f = join(Wf, 'fn.md')
    writeFileSync(f, 'Intro[^a] and ^[inline *x*] end.\n\n[^a]: note text\n\nשלום[^a] עולם\n\nlast\n')
    await ui.openViaDialog(app, win, f)
    await waitFor(async () => (await ui.activeTitle(win)) === 'fn.md', { what: 'tab fn.md' })
    const lineOf = (text) => win.locator('.cm-content .cm-line', { hasText: text })
    const activeLine = () => win.evaluate(() => (getSelection().anchorNode?.parentElement?.closest('.cm-line') ?? null)?.innerText ?? '')
    const caretFar = async () => { await ui.focusEditor(win); await win.keyboard.press('Control+End') }
    const refs = () => lineOf('Intro').first().locator('.cm-footnote-ref')

    await check('FN-1', 'footnotes', 'ref widgets show 1 and 2, the definition marker shows "1." (raw [^a] / ^[ gone) with the caret elsewhere', async () => {
        await caretFar()
        await waitFor(async () => (await refs().count()) === 2, { what: 'two ref widgets' })
        eq(await refs().allInnerTexts(), ['1', '2'])
        await waitFor(async () => (await lineOf('note text').first().locator('.cm-footnote-def').count()) === 1, { what: 'def widget' })
        eq((await lineOf('note text').first().locator('.cm-footnote-def').innerText()).trim(), '1.')
        const t = await lineOf('Intro').first().innerText()
        assert(!t.includes('[^a]') && !t.includes('^['), 'raw footnote syntax visible: ' + JSON.stringify(t))
    })
    await check('FN-2', 'footnotes', 'real mouse hover over the first ref widget shows .cm-footnote-tooltip with the note text', async () => {
        await caretFar()
        const box = await refs().first().boundingBox(); assert(box, 'no ref widget box')
        await win.mouse.move(2, 2)
        await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 })
        await waitFor(() => win.evaluate(() => /note text/.test(document.querySelector('.cm-footnote-tooltip')?.textContent ?? '')), { timeout: 8000, what: 'footnote tooltip with note text' })
        await win.mouse.move(2, 2)
    })
    await check('FN-3', 'footnotes', 'Ctrl+click ref moves the caret to the definition text; Ctrl+click the def marker goes back to the ref line', async () => {
        await caretFar()
        await refs().first().click({ modifiers: ['Control'] })
        await waitFor(async () => (await activeLine()).includes('note text'), { what: 'caret on the definition line' })
        const sel = await win.evaluate(() => { const s = getSelection(); return s.anchorNode?.textContent ?? '' })
        assert(sel.includes('note text') || sel.includes('[^a]'), 'selection not in the definition: ' + JSON.stringify(sel))
        await waitFor(async () => (await lineOf('note text').first().locator('.cm-footnote-def').count()) === 1, { what: 'def widget back after caret moved' })
        await lineOf('note text').first().locator('.cm-footnote-def').click({ modifiers: ['Control'] })
        await waitFor(async () => (await activeLine()).includes('Intro'), { what: 'caret back on the ref line' })
    })
    await check('FN-4', 'footnotes', 'plain click on the inline widget opens ^[inline x] raw, with the inner *x* still live-previewed (italic, stars hidden)', async () => {
        await caretFar()
        await refs().nth(1).click()
        await waitFor(async () => (await lineOf('Intro').first().innerText()).includes('^[inline'), { what: 'raw ^[inline after click' })
        const r = await win.evaluate(() => {
            const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /Intro/.test(x.innerText))
            const em = [...l.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent === 'x' && getComputedStyle(e).fontStyle === 'italic')
            return { text: l.innerText, em: !!em, widgets: l.querySelectorAll('.cm-footnote-ref').length }
        })
        assert(r.text.includes('^[inline') && !r.text.includes('*x*'), 'inner emphasis not previewed: ' + JSON.stringify(r.text))
        assert(r.em, 'no italic element holding x: ' + JSON.stringify(r))
        eq(r.widgets, 1, 'only the [^a] widget should remain on the line')
    })
    await check('FN-5', 'footnotes', 'File > Export to HTML has sup refs to #fn-1/#fn-2 and <section class="footnotes"> with two li', async () => {
        const dst = join(Wf, 'fn-out.html'); await ui.stubSave(app, dst)
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to HTML', { exact: true }).click()
        await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 60000, what: 'Export to HTML file' })
        const h = readFileSync(dst, 'utf8')
        assert(h.includes('<section class="footnotes">'), 'no footnotes section')
        const sec = h.slice(h.indexOf('<section class="footnotes">'), h.indexOf('</section>', h.indexOf('<section class="footnotes">')))
        eq((sec.match(/<li\b/g) || []).length, 2, 'li count in section')
        assert(/<sup><a href="#fn-1"/.test(h) && /<sup><a href="#fn-2"/.test(h), 'sup refs to #fn-1/#fn-2 missing')
        assert(sec.includes('id="fn-1"') && sec.includes('id="fn-2"'), 'li ids missing')
        assert(!h.includes('[^a]') && !h.includes('^[inline'), 'raw footnote source leaked into the export')
    })
    await check('FN-6', 'footnotes', 'Hebrew line "שלום[^a] עולם" keeps its widget and word order; no console errors or page errors during the scenario', async () => {
        await caretFar()
        await waitFor(async () => (await lineOf('שלום').first().locator('.cm-footnote-ref').count()) === 1, { what: 'Hebrew-line widget' })
        const r = await win.evaluate(() => { const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /שלום/.test(x.innerText)); return { dir: l.querySelector('.cm-footnote-ref').getAttribute('dir'), text: l.innerText } })
        eq(r.dir, 'ltr', 'widget dir')
        assert(r.text.indexOf('שלום') >= 0 && r.text.indexOf('שלום') < r.text.indexOf('עולם'), 'Hebrew text lost/reordered: ' + JSON.stringify(r.text))
        assert(!r.text.includes('[^a]'), 'raw ref visible with caret outside')
        const pe = pageErrors.slice(errs0); assert(pe.length === 0, 'page errors: ' + JSON.stringify(pe.slice(0, 3)))
        assert(consoleErrs.length === 0, 'console errors: ' + JSON.stringify(consoleErrs.slice(0, 3)))
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('footnotes', e) } finally { await reap('footnotes') }

// ---------------------------------------------------------------- scenario: callouts (F3, Docs/internal/callouts-spec.md)
// Real typing / mouse / keyboard / computed colours / the export path: what jsdom cannot cover. The fixture is opened from a file; CO-1 types its own callout at the end.
if (want('callouts')) try {
    const Uc = tmp('nf-co-u-'), Wc = tmp('nf-co-w-'); cleanup.push(Uc, Wc)
    const { app, win } = await L(Uc)
    const f = join(Wc, 'co.md')
    // line numbers: 6 = "[!note]- Folded T" header, 7 = its hidden body, 9 = Hebrew tip header
    writeFileSync(f, 'Intro line\n\n> [!warning] Plain\n> body warn\n\n> [!note]- Folded T\n> hidden body\n\n> [!tip] טיפ חשוב\n> גוף\n\n> [!info] Outer\n> > [!danger] Inner\n> > inner body\n\nlast\n')
    await ui.openViaDialog(app, win, f)
    await waitFor(async () => (await ui.activeTitle(win)) === 'co.md', { what: 'tab co.md' })
    const lineOf = (text) => win.locator('.cm-content .cm-line', { hasText: text })
    const activeLine = () => win.evaluate(() => (getSelection().anchorNode?.parentElement?.closest('.cm-line') ?? null)?.innerText ?? '')
    const caretFar = async () => { await ui.focusEditor(win); await win.keyboard.press('Control+End') }
    const goToLine = async (n) => {
        await ui.focusEditor(win); await win.keyboard.press('Control+g')
        await win.locator('input[type=number]').fill(String(n)); await win.keyboard.press('Enter')
        await waitFor(async () => (await win.locator('input[type=number]').count()) === 0, { what: 'Go to Line dialog closed' })
    }
    const chevron = () => lineOf('Folded T').first().locator('.cm-callout-fold')
    const bodyShown = async () => (await lineOf('hidden body').count()) > 0
    const dirty = async () => (await ui.tabsInfo(win)).find(t => t.active)?.dirty
    // CO-1 types into this doc, so fold checks compare against the dirty flag they started with, not against false

    await check('CO-1', 'callouts', 'typing "> [!warning] Careful" + body: header widget (visible icon svg, title) with the caret off the line; caret back on it shows raw [!warning]', async () => {
        await caretFar()
        await win.keyboard.press('Enter'); await win.keyboard.press('Enter')
        await win.keyboard.type('> [!warning] Careful'); await win.keyboard.press('Enter'); await win.keyboard.type('typed body')
        const hdr = lineOf('Careful').first()
        await waitFor(async () => (await hdr.locator('.cm-callout-header').count()) === 1, { what: 'header widget on typed callout' })
        const box = await hdr.locator('svg.cm-callout-icon').boundingBox(); assert(box && box.width > 0 && box.height > 0, 'icon svg has no size: ' + JSON.stringify(box))
        assert(await hdr.locator('svg.cm-callout-icon').isVisible(), 'icon not visible')
        eq((await hdr.locator('.cm-callout-title').innerText()).trim(), 'Careful', 'title text')
        const t = await hdr.innerText(); assert(!t.includes('[!warning]'), 'raw marker visible with caret off the line: ' + JSON.stringify(t))
        await win.keyboard.press('ArrowUp')
        await waitFor(async () => (await lineOf('Careful').first().innerText()).includes('[!warning]'), { what: 'raw [!warning] with caret on the header' })
        eq(await lineOf('Careful').first().locator('.cm-callout-header').count(), 0, 'widget still there on the caret line')
    })
    await check('CO-2', 'callouts', 'real mouse click on the .cm-callout-fold chevron of "> [!note]- T" shows then hides the body line; the doc stays unmodified', async () => {
        await caretFar()
        const dirty0 = await dirty()
        await waitFor(async () => (await chevron().count()) === 1, { what: 'chevron on the folded callout' })
        assert(!(await bodyShown()), 'body visible while folded by default')
        await chevron().click()
        await waitFor(bodyShown, { what: 'body shown after chevron click' })
        await chevron().click()
        await waitFor(async () => !(await bodyShown()), { what: 'body hidden after second click' })
        await chevron().click()
        await waitFor(bodyShown, { what: 'body shown after third click' })
        await chevron().click()
        await waitFor(async () => !(await bodyShown()), { what: 'body hidden after fourth click' })
        eq(await dirty(), dirty0, 'dirty flag after fold clicks')
        assert(!(await ui.editorText(win)).includes('Folded T\n> hidden'), 'fold changed the visible text')
    })
    await check('CO-3', 'callouts', 'ArrowDown from the raw header of a folded callout unfolds the body', async () => {
        await caretFar()
        assert(!(await bodyShown()), 'precondition: body folded')
        await goToLine(6)   // header: caret on it, raw
        await waitFor(async () => (await activeLine()).includes('[!note]-'), { what: 'caret on the raw header' })
        assert(!(await bodyShown()), 'fold opened by landing on the header itself')
        await win.keyboard.press('ArrowDown')
        await waitFor(bodyShown, { what: 'body unfolded after ArrowDown from the header (caret: ' + (await activeLine()).slice(0, 30) + ')' })
    })
    await check('CO-3b', 'callouts', 'Ctrl+G (Go to Line) to a line inside a folded body unfolds it', async () => {
        await caretFar()
        await waitFor(async () => (await chevron().count()) === 1, { what: 'chevron' })
        if (await bodyShown()) { await chevron().click(); await waitFor(async () => !(await bodyShown()), { what: 'refolded' }) }
        await goToLine(7)
        await waitFor(bodyShown, { what: 'body unfolded after Go to line 7' })
    })
    const lum = (c) => { const v = c.map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] }
    const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
    // nativeTheme.themeSource does not flip prefers-color-scheme under Xephyr, so use Settings > App theme (the real user path)
    const setTheme = async (t) => {
        await win.locator('button[title="Settings"]').click()
        await win.locator('select', { has: win.locator('option[value="dark"]') }).selectOption(t)
        await win.locator('[class*=backButton]').click()
    }
    const paint = (theme) => win.evaluate(() => {
        const parse = (s) => { const m = s.match(/[\d.]+/g).map(Number); return { rgb: m.slice(0, 3), a: m.length > 3 ? m[3] : 1 } }
        const over = (top, base) => ({ rgb: top.rgb.map((c, i) => c * top.a + base.rgb[i] * (1 - top.a)), a: 1 })
        const bgOf = (el) => { const chain = []; for (let e = el; e; e = e.parentElement) { const p = parse(getComputedStyle(e).backgroundColor); if (p.a > 0) { chain.push(p); if (p.a === 1) break } } let acc = { rgb: [255, 255, 255], a: 1 }; for (const p of chain.reverse()) acc = over(p, acc); return acc }
        const one = (text) => { const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => x.innerText.includes(text)); const cs = getComputedStyle(l); return { cls: l.className, color: parse(cs.color).rgb, bg: bgOf(l).rgb, bar: cs.backgroundImage, theme: document.body.getAttribute('data-theme') } }
        return { warn: one('body warn'), note: one('Folded T') }
    })
    await check('CO-4', 'callouts', 'callout line text vs its tint is >= 4.5:1 in light and dark; the left-bar colour differs between note and warning', async () => {
        try {
            for (const theme of ['light', 'dark']) {
                await setTheme(theme)
                await waitFor(() => win.evaluate((t) => document.body.getAttribute('data-theme') === t, theme), { what: `body data-theme=${theme}` })
                await caretFar(); await sleep(300)
                const p = await paint(theme)
                for (const k of ['warn', 'note']) {
                    assert(/cm-callout/.test(p[k].cls), `${theme}/${k}: not a callout line: ${p[k].cls}`)
                    const r = ratio(p[k].color, p[k].bg); assert(r >= 4.5, `${theme}/${k}: contrast ${r.toFixed(2)} (text ${p[k].color} on ${p[k].bg.map(Math.round)})`)
                }
                assert(p.warn.bar !== p.note.bar, `${theme}: bar identical for note and warning: ${p.warn.bar}`)
            }
        } finally { await setTheme('light').catch(() => {}) }
    })
    await check('CO-5', 'callouts', 'Hebrew title "> [!tip] טיפ חשוב": the title resolves right-to-left and the icon is still there', async () => {
        await caretFar()
        const hdr = lineOf('טיפ חשוב').first()
        await waitFor(async () => (await hdr.locator('svg.cm-callout-icon').count()) === 1, { what: 'icon on the Hebrew header' })
        const r = await win.evaluate(() => {
            const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => x.innerText.includes('טיפ חשוב'))
            const titles = [...l.querySelectorAll('.cm-callout-title')]
            return { n: titles.length, rtl: titles.map(t => ({ dir: t.getAttribute('dir'), computed: getComputedStyle(t).direction, matchesRtl: t.matches(':dir(rtl)') })), text: l.innerText }
        })
        assert(r.n >= 1, 'no .cm-callout-title: ' + JSON.stringify(r))
        assert(r.rtl.every(t => t.computed === 'rtl' || t.matchesRtl), 'title not rtl: ' + JSON.stringify(r.rtl))
        assert(!r.text.includes('[!tip]'), 'raw marker visible: ' + JSON.stringify(r.text))
    })
    await check('CO-6', 'callouts', 'File > Export to HTML: div.callout.callout-warning, closed details.callout, a nested .callout, an svg in every title, the .callout CSS', async () => {
        await caretFar()
        const dst = join(Wc, 'co-out.html'); await ui.stubSave(app, dst)
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to HTML', { exact: true }).click()
        await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 60000, what: 'Export to HTML file' })
        const h = readFileSync(dst, 'utf8')
        assert(/<div class="callout callout-warning"/.test(h), 'no div.callout.callout-warning')
        assert(/<details class="callout callout-note"(?![^>]*\bopen)[^>]*>/.test(h), 'no closed details.callout for [!note]-')
        const b = h.slice(h.indexOf('</head>')), i = b.indexOf('callout-info'), j = b.indexOf('callout-danger')
        assert(i >= 0 && j > i && b.slice(i, j).includes('callout-content'), 'danger callout not nested in the info content: ' + b.slice(Math.max(i, 0), Math.max(i, 0) + 700).replace(/\s+/g, ' '))
        const titles = h.match(/<(?:div|summary) class="callout-title">/g) || []
        const withSvg = h.match(/<(?:div|summary) class="callout-title">\s*<svg/g) || []
        assert(titles.length >= 5, 'expected >= 5 callout titles, got ' + titles.length)
        eq(withSvg.length, titles.length, 'titles with an svg')
        assert(/\.callout\s*\{/.test(h) && /\.callout-warning\b/.test(h), 'callout CSS rules missing')
        assert(!h.includes('[!warning]') && !h.includes('[!note]'), 'raw callout marker leaked into the export')
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('callouts', e) } finally { await reap('callouts') }

// ---------------------------------------------------------------- scenario: mermaid (F4, Docs/internal/mermaid-spec.md)
// Real Mermaid layout + CSS under the app CSP (script-src 'self'), the lazy chunk, theme re-render, the export path: what jsdom cannot cover.
if (want('mermaid')) try {
    const Um = tmp('nf-mm-u-'), Wm = tmp('nf-mm-w-'); cleanup.push(Um, Wm)
    const { app, win } = await L(Um)
    const consoleMsgs = []
    win.on('console', m => consoleMsgs.push(`[${m.type()}] ${m.text()}`.slice(0, 300)))
    const errs0 = pageErrors.length
    await win.evaluate(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)) })
    const f = join(Wm, 'mm.md')
    writeFileSync(f, 'Intro line\n\n```mermaid\nflowchart TD\n  A[Start] --> B{Ok?}\n  B -->|yes| C[Done]\n  B -->|no| A\n```\n\nMiddle line\n\n```mermaid\nsequenceDiagram\n  Alice->>Bob: Hello Bob\n  Bob-->>Alice: Hi Alice\n```\n\n```mermaid\nthis is not ((a diagram\n```\n\nlast\n')
    // performance.getEntriesByType('resource') does not list file:// module scripts, so ask the debugger (enable replays scriptParsed for every loaded script)
    const chunkNames = async () => {
        const s = await win.context().newCDPSession(win); const u = []
        s.on('Debugger.scriptParsed', e => u.push(e.url))
        await s.send('Debugger.enable'); await sleep(300); await s.send('Debugger.disable'); await s.detach()
        return u.filter(n => /mermaid|flowchart|sequenceDiagram/i.test(n)).map(n => n.split('/').pop())
    }
    // MM-1 runs BEFORE the fixture is opened: a fresh profile has no mermaid block
    await check('MM-1', 'mermaid', 'startup: before any mermaid block is open no mermaid chunk was fetched', async () => {
        const n = await chunkNames(); eq(n.length, 0, 'mermaid chunk loaded at startup: ' + JSON.stringify(n))
    })
    await ui.openViaDialog(app, win, f)
    await waitFor(async () => (await ui.activeTitle(win)) === 'mm.md', { what: 'tab mm.md' })
    await ui.focusEditor(win); await win.keyboard.press('Control+End')
    const ok = win.locator('.cm-mermaid:not(.cm-mermaid-error)')
    const err = win.locator('div.cm-mermaid-error')
    const svgInfo = (i) => win.evaluate((i) => {
        const w = document.querySelectorAll('.cm-mermaid:not(.cm-mermaid-error)')[i]; const s = w?.querySelector('svg'); if (!s) return null
        const r = s.getBoundingClientRect(); const shape = s.querySelector('.node rect, .node polygon, .node path'); const cs = shape && getComputedStyle(shape)
        return { w: r.width, h: r.height, labels: [...s.querySelectorAll('text')].map(t => t.textContent.trim()).filter(Boolean), tspans: s.querySelectorAll('tspan').length, style: s.querySelectorAll('style').length,
            fill: cs?.fill, stroke: cs?.stroke, html: s.outerHTML.length, foreign: s.querySelectorAll('foreignObject').length }
    }, i)
    await check('MM-2', 'mermaid', 'flowchart fence, caret outside: div.cm-mermaid svg with <text> labels, non-zero size, Mermaid <style> applied (node fill/stroke not default), no cm-mermaid-error on it, no CSP violation, no page error', async () => {
        await waitFor(async () => (await svgInfo(0)) !== null, { timeout: 60000, what: 'first mermaid svg (chunk load + render)' })
        const r = await svgInfo(0)
        assert(r.w > 20 && r.h > 20, 'svg has no size: ' + JSON.stringify(r))
        for (const l of ['Start', 'Ok?', 'Done']) assert(r.labels.some(t => t.includes(l)), `label "${l}" missing: ` + JSON.stringify(r.labels))
        assert(r.style >= 1, 'no <style> in svg')
        assert(r.fill !== 'rgb(0, 0, 0)' && r.fill !== 'none' && r.stroke !== 'none', `node shape unstyled (fill ${r.fill}, stroke ${r.stroke})`)
        eq(r.foreign, 0, 'foreignObject in svg')
        eq(await win.locator('.cm-mermaid-error').first().evaluate(e => e.querySelector('svg') !== null).catch(() => false), false, 'error widget contains an svg')
        const csp = await win.evaluate(() => window.__csp); eq(csp.length, 0, 'CSP violations: ' + JSON.stringify(csp))
        const bad = consoleMsgs.filter(m => /Content Security Policy|Refused to/i.test(m)); eq(bad.length, 0, 'CSP console: ' + JSON.stringify(bad.slice(0, 3)))
        const pe = pageErrors.slice(errs0); assert(pe.length === 0, 'page errors: ' + JSON.stringify(pe.slice(0, 3)))
        const n = await chunkNames(); assert(n.length > 0, 'no mermaid chunk among loaded scripts after rendering')
        await win.screenshot({ path: join(shots, `${target}-mermaid.png`) }).catch(() => {})
    })
    await check('MM-3', 'mermaid', 'sequence diagram renders: svg with <text> for Alice, Bob and the messages, non-zero size', async () => {
        await waitFor(async () => (await svgInfo(1)) !== null, { timeout: 60000, what: 'second mermaid svg' })
        const r = await svgInfo(1)
        assert(r.w > 20 && r.h > 20, 'svg has no size: ' + JSON.stringify(r))
        for (const l of ['Alice', 'Bob', 'Hello Bob', 'Hi Alice']) assert(r.labels.some(t => t.includes(l)), `label "${l}" missing: ` + JSON.stringify(r.labels))
        eq((await win.evaluate(() => window.__csp)).length, 0, 'CSP violations')
    })
    await check('MM-4', 'mermaid', 'invalid syntax: div.cm-mermaid-error with message text, no svg, no page error, the other two diagrams still render', async () => {
        await waitFor(async () => (await err.count()) === 1, { timeout: 30000, what: 'error box' })
        const t = (await err.first().innerText()).trim(); assert(t.length > 0, 'empty error box')
        eq(await err.first().locator('svg').count(), 0, 'svg inside the error box')
        eq(await ok.count(), 2, 'good diagrams')
        const pe = pageErrors.slice(errs0); assert(pe.length === 0, 'page errors: ' + JSON.stringify(pe.slice(0, 3)))
        return 'error text: ' + t.replace(/\s+/g, ' ').slice(0, 80)
    })
    await check('MM-5', 'mermaid', 'click the flowchart: raw source appears (that widget gone, ```mermaid fence + "flowchart TD" visible); caret away brings the diagram back', async () => {
        await ok.first().click()
        await waitFor(async () => (await ok.count()) === 1, { what: 'flowchart widget gone after click' })
        await waitFor(async () => { const t = await ui.editorText(win); return t.includes('flowchart TD') && t.includes('A[Start]') }, { what: 'raw source visible' })
        assert((await win.locator('.cm-content').innerText()).includes('flowchart TD'), 'raw source not visible in the DOM')
        await win.keyboard.press('Control+End')
        await waitFor(async () => (await ok.count()) === 2, { timeout: 30000, what: 'diagram back after caret left' })
        assert(!(await win.locator('.cm-content').innerText()).includes('flowchart TD'), 'raw source still visible with caret outside')
    })
    const setTheme = async (t) => {
        await win.locator('button[title="Settings"]').click()
        await win.locator('select', { has: win.locator('option[value="dark"]') }).selectOption(t)
        await win.locator('[class*=backButton]').click()
    }
    const look = () => win.evaluate(() => {
        const s = document.querySelector('.cm-mermaid:not(.cm-mermaid-error) svg'); if (!s) return null
        const n = s.querySelector('.node rect, .node polygon, .node path'); const t = s.querySelector('text')
        return { theme: document.body.getAttribute('data-theme'), fill: n && getComputedStyle(n).fill, text: t && getComputedStyle(t).fill, css: [...s.querySelectorAll('style')].map(x => x.textContent).join('').length, html: s.innerHTML.length }
    })
    await check('MM-6', 'mermaid', 'Settings > App theme dark: the visible diagram re-renders (node fill and/or label colour differ); back to light restores it', async () => {
        try {
            await ui.focusEditor(win); await win.keyboard.press('Control+End')
            await waitFor(async () => (await look()) !== null, { what: 'light svg' })
            const light = await look()
            await setTheme('dark')
            await waitFor(() => win.evaluate(() => document.body.getAttribute('data-theme') === 'dark'), { what: 'data-theme=dark' })
            await ui.focusEditor(win); await win.keyboard.press('Control+End')
            await waitFor(async () => { const d = await look(); return d && d.theme === 'dark' && (d.fill !== light.fill || d.text !== light.text) }, { timeout: 30000, what: 'diagram re-rendered in dark (light was ' + JSON.stringify(light) + ')' })
            const dark = await look()
            await setTheme('light')
            await ui.focusEditor(win); await win.keyboard.press('Control+End')
            await waitFor(async () => { const d = await look(); return d && d.theme === 'light' && d.fill === light.fill && d.text === light.text }, { timeout: 30000, what: 'diagram back to light colours' })
            return `light ${light.fill}/${light.text}, dark ${dark.fill}/${dark.text}`
        } finally { await setTheme('light').catch(() => {}) }
    })
    await check('MM-7', 'mermaid', 'File > Export to HTML: two div.mermaid-diagram with svg, a pre.mermaid-error, no <script>', async () => {
        await ui.focusEditor(win); await win.keyboard.press('Control+End')
        const dst = join(Wm, 'mm-out.html'); await ui.stubSave(app, dst)
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to HTML', { exact: true }).click()
        await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 60000, what: 'Export to HTML file' })
        const h = readFileSync(dst, 'utf8')
        const d = h.match(/<div class="mermaid-diagram"[^>]*>\s*<svg/g) || []
        eq(d.length, 2, 'div.mermaid-diagram with svg')
        assert(/<pre class="mermaid-error"/.test(h), 'no pre.mermaid-error')
        assert(!/<script/i.test(h), '<script in export')
        assert(!/<foreignObject/i.test(h), 'foreignObject in export')
        assert(h.includes('Start') && h.includes('Alice'), 'diagram labels missing from export')
        assert(!/<code class="language-mermaid"/.test(h), 'raw mermaid code block left in export')
    })
    await check('MM-8', 'mermaid', 'diagrams fit the editor: each svg width <= .cm-content width, scroller has no horizontal overflow', async () => {
        await ui.focusEditor(win); await win.keyboard.press('Control+End')
        await waitFor(async () => (await ok.count()) === 2, { what: 'both diagrams' })
        const r = await win.evaluate(() => { const c = document.querySelector('.cm-content').getBoundingClientRect(), sc = document.querySelector('.cm-scroller')
            return { content: c.width, svgs: [...document.querySelectorAll('.cm-mermaid svg')].map(s => s.getBoundingClientRect().width), sw: sc.scrollWidth, cw: sc.clientWidth } })
        assert(r.svgs.length >= 2 && r.svgs.every(w => w > 0 && w <= r.content + 1), 'svg wider than content: ' + JSON.stringify(r))
        assert(r.sw <= r.cw + 1, 'horizontal overflow on the scroller: ' + JSON.stringify(r))
    })
    await check('MM-9', 'mermaid', 'repro: classDef mask-image:url(http://e.test/..) a flowchart image-shape node, a sequence participant icon and a $$ label with <img>, and the YAML-alias and explicit-key forms of img with a scheme-only host (http:e.test/x.png) cause zero network requests to e.test while rendering in the editor and during HTML export (CSS must not reach the live DOM unsanitized)', async () => {
        const f2 = join(Wm, 'mm-net.md')
        writeFileSync(f2, 'net\n\n```mermaid\nstateDiagram-v2\nA --> B\nclassDef x mask-image:url(http://e.test/1.png)\nclass A x\n```\n\n```mermaid\nflowchart TD\nA@{ img: "http://e.test/img.png", label: "x", pos: "t", w: 60, h: 60 }\n```\n\n```mermaid\nsequenceDiagram\nparticipant A@{ \"icon\": \"https://e.test/p.png\" }\nA->>A: hi\n```\n\n```mermaid\nsequenceDiagram\nA->>B: $$x$$ <img src=\"https://e.test/q.png\">\n```\n\n```mermaid\nflowchart TD\nA@{ label: &k img, *k : \"http:e.test/a.png\", w: 60, h: 60 }\n```\n\n```mermaid\nflowchart TD\nA@{\n  ? img # c\n  : \"http:e.test/b.png\"\n}\n```\n\nlast\n')
        const cdp = await win.context().newCDPSession(win); const reqs = new Map() // requestId -> { url, failed, blockedReason, ok }
        cdp.on('Network.requestWillBeSent', e => reqs.set(e.requestId, { url: e.request.url }))
        cdp.on('Network.loadingFailed', e => { const r = reqs.get(e.requestId); if (r) { r.failed = true; r.blockedReason = e.blockedReason; r.err = e.errorText } })
        cdp.on('Network.responseReceived', e => { const r = reqs.get(e.requestId); if (r) r.ok = true })
        await cdp.send('Network.enable')
        try {
            // Main document must never hold the host in an attribute, even transiently (Mermaid must run in the sandboxed frame, not here)
            await win.evaluate(() => { window.__attrHits = []; const scan = (n) => { if (n.nodeType !== 1) return; for (const el of [n, ...n.querySelectorAll('*')]) for (const a of el.attributes) if (/e\.test/i.test(a.value)) window.__attrHits.push(el.localName + '[' + a.name + ']') }; new MutationObserver(ms => { for (const m of ms) { if (m.type === 'attributes' && /e\.test/i.test(m.target.getAttribute(m.attributeName) || '')) window.__attrHits.push(m.target.localName + '[' + m.attributeName + ']'); m.addedNodes.forEach(scan) } }).observe(document.documentElement, { subtree: true, childList: true, attributes: true }) })
            await ui.openViaDialog(app, win, f2)
            await waitFor(async () => (await ui.activeTitle(win)) === 'mm-net.md', { what: 'tab mm-net.md' })
            await ui.focusEditor(win); await win.keyboard.press('Control+End')
            await waitFor(async () => (await ok.count()) >= 1, { timeout: 60000, what: 'repro diagram rendered (or errored) in the editor' }).catch(() => {})
            await sleep(1500)
            const dst = join(Wm, 'mm-net-out.html'); await ui.stubSave(app, dst)
            await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to HTML', { exact: true }).click()
            await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 60000, what: 'Export to HTML file' })
            await sleep(1500)
            // requestWillBeSent also fires for requests the frame's CSP then blocks, so judge the outcome: every request to e.test must end in
            // loadingFailed with blockedReason 'csp' (a DNS failure or a response means it left the machine). The count must be > 0 (frame requests
            // are visible to this session; a vacuous pass would hide a broken probe).
            const att = [...reqs.values()].filter(r => /e\.test/i.test(r.url))
            const bad = att.filter(r => !(r.failed && r.blockedReason === 'csp') || r.ok)
            assert(att.length > 0, 'no attempted request to e.test seen at all: the probe cannot see the frame, or Mermaid no longer tries')
            eq(bad.length, 0, 'e.test requests not blocked by CSP: ' + JSON.stringify(bad.slice(0, 3)))
            const attrHits = await win.evaluate(() => { const l = [...(window.__attrHits || [])]; for (const el of document.querySelectorAll('*')) for (const a of el.attributes) if (/e\.test/i.test(a.value)) l.push(el.localName + '[' + a.name + ']'); return l })
            eq(attrHits.length, 0, 'main document attributes containing e.test: ' + JSON.stringify(attrHits.slice(0, 5)))
            // The preload must not reach the sandboxed frame: no electronAPI / ipcRenderer / require inside mermaid-frame.html
            const fr = win.frames().find(f => /mermaid-frame\.html/.test(f.url()))
            assert(fr, 'mermaid frame not found among ' + JSON.stringify(win.frames().map(f => f.url())))
            const leak = await fr.evaluate(() => ({ api: typeof window.electronAPI, ipc: typeof window.ipcRenderer, req: typeof window.require }))
            eq(JSON.stringify(leak), JSON.stringify({ api: 'undefined', ipc: 'undefined', req: 'undefined' }), 'frame sees Electron bridges')
            // A URL in a label is plain text now (the error box echoes the source), but it must not be live: no attribute, <style> text or url() may hold it.
            const exp = readFileSync(dst, 'utf8')
            const live = [...(exp.match(/<[^<>]*e\.test[^<>]*>/gi) || []), ...(exp.match(/<style[^>]*>[\s\S]*?<\/style>/gi) || []).filter(t => /e\.test/i.test(t)), ...(exp.match(/url\([^)]*e\.test[^)]*\)/gi) || [])]
            eq(live.length, 0, 'e.test in an attribute, <style> or url() of the exported html: ' + JSON.stringify(live.slice(0, 2)).slice(0, 300))
            return `${reqs.size} requests seen, ${att.length} to e.test all blocked by CSP`
        } finally { await cdp.send('Network.disable').catch(() => {}); await cdp.detach().catch(() => {}) }
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('mermaid', e) } finally { await reap('mermaid') }

// ---------------------------------------------------------------- scenario: front matter (F5, Docs/internal/frontmatter-spec.md)
// Real layout, computed fonts/colours/direction, mouse click, export and keystroke timing: what jsdom cannot cover.
if (want('frontmatter')) try {
    const Uf = tmp('nf-fm-u-'), Wf = tmp('nf-fm-w-'); cleanup.push(Uf, Wf)
    const { app, win } = await L(Uf)
    const errs0 = pageErrors.length
    const f = join(Wf, 'fm.md')
    writeFileSync(f, '---\ntitle: Sample Title\nauthor: שלום עולם\ntags: [alpha, beta, gamma]\ndate: 2026-03-05\nmeta:\n  nested: one\n  other: two\n---\n# Body Heading\n\nBody text line.\n')
    await ui.openViaDialog(app, win, f)
    await waitFor(async () => (await ui.activeTitle(win)) === 'fm.md', { what: 'tab fm.md' })
    const box = win.locator('.cm-content div.cm-properties')
    const caretFar = async () => { await ui.focusEditor(win); await win.keyboard.press('Control+End') }

    await check('FM-1', 'frontmatter', 'front matter at the top renders div.cm-properties with 5 rows (title, Hebrew author, tags chips, date, nested map), no hr and no YAML line/heading in the editor, Hebrew value right-to-left', async () => {
        await caretFar()
        await waitFor(async () => (await box.count()) === 1, { what: 'box with the caret in the body' })
        const r = await win.evaluate(() => {
            const b = document.querySelector('.cm-content div.cm-properties')
            const rows = [...b.querySelectorAll('.cm-property')].map(p => ({
                key: p.querySelector('.cm-property-key')?.textContent, val: p.querySelector('.cm-property-value')?.textContent,
                chips: [...p.querySelectorAll('.cm-property-chip')].map(c => c.textContent),
                dir: getComputedStyle(p.querySelector('.cm-property-value')).direction,
            }))
            const lines = [...document.querySelectorAll('.cm-content .cm-line')]
            const top = document.querySelector('.cm-content').getBoundingClientRect().top
            return {
                header: b.querySelector('.cm-properties-header')?.textContent, rows, hr: document.querySelectorAll('.cm-content hr, .cm-content .cm-hr').length,
                yamlLines: lines.filter(l => /Sample Title|tags:|nested:/.test(l.innerText)).length, boxTop: b.getBoundingClientRect().top - top,
                firstLine: lines[0]?.innerText, errorBox: !!b.closest('.cm-properties-error') || b.classList.contains('cm-properties-error'),
            }
        })
        eq(r.header, 'Properties', 'header'); eq(r.errorBox, false, 'error box for valid YAML')
        eq(r.rows.map(x => x.key).join(','), 'title,author,tags,date,meta', 'row keys')
        const by = Object.fromEntries(r.rows.map(x => [x.key, x]))
        eq(by.title.val, 'Sample Title', 'title'); eq(by.author.val, 'שלום עולם', 'Hebrew value')
        eq(by.tags.chips.join(','), 'alpha,beta,gamma', 'tag chips'); eq(by.date.val, '2026-03-05', 'date')
        assert(/nested/.test(by.meta.val) && /one/.test(by.meta.val) && /other/.test(by.meta.val), 'nested map text: ' + by.meta.val)
        eq(by.author.dir, 'rtl', 'Hebrew value direction'); eq(by.title.dir, 'ltr', 'Latin value direction')
        eq(r.hr, 0, 'hr elements'); eq(r.yamlLines, 0, 'raw YAML lines visible next to the box')
        assert(r.boxTop < 40, 'box not at the top of the content: ' + r.boxTop)
        assert(/Body Heading/.test(r.firstLine), 'first editor line is not the body heading: ' + JSON.stringify(r.firstLine))
        await win.screenshot({ path: join(shots, `${target}-frontmatter.png`) }).catch(() => {})
    })
    await check('FM-2', 'frontmatter', 'click the box: raw YAML in monospace (cm-frontmatter-line), fences faint, box gone; cursor to the body brings the box back', async () => {
        await caretFar()
        await waitFor(async () => (await box.count()) === 1, { what: 'box' })
        await box.locator('.cm-properties-header').click()
        await waitFor(async () => (await box.count()) === 0, { what: 'box gone after click' })
        const r = await win.evaluate(() => {
            const ls = [...document.querySelectorAll('.cm-content .cm-frontmatter-line')]
            const plain = [...document.querySelectorAll('.cm-content .cm-line:not(.cm-frontmatter-line)')][0]
            const f = document.querySelector('.cm-content .cm-frontmatter-line .cm-faint-syntax')
            return { n: ls.length, fonts: ls.map(l => getComputedStyle(l).fontFamily), text: ls.map(l => l.innerText).join('\n'),
                bodyFont: plain && getComputedStyle(plain).fontFamily, faint: f && { text: f.textContent, opacity: getComputedStyle(f).opacity, color: getComputedStyle(f).color }, lineColor: ls[1] && getComputedStyle(ls[1]).color }
        })
        eq(r.n, 9, 'cm-frontmatter-line count (fence + 7 YAML + fence)')
        assert(r.fonts.every(x => /mono|courier|consolas/i.test(x)), 'not monospace: ' + JSON.stringify(r.fonts[0]))
        assert(r.fonts[0] !== r.bodyFont, 'same font as the body: ' + r.bodyFont)
        assert(/title: Sample Title/.test(r.text) && /---/.test(r.text), 'raw YAML missing: ' + r.text)
        assert(r.faint && r.faint.text.trim() === '---', 'fence not marked faint: ' + JSON.stringify(r.faint))
        assert(r.faint.opacity !== '1' || r.faint.color !== r.lineColor, 'faint fence looks like the YAML text: ' + JSON.stringify(r.faint))
        await win.keyboard.press('Control+End')
        await waitFor(async () => (await box.count()) === 1, { what: 'box back with the caret in the body' })
        eq(await win.locator('.cm-content .cm-frontmatter-line').count(), 0, 'raw YAML lines left behind')
    })
    const lum = (c) => { const v = c.map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] }
    const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
    // nativeTheme.themeSource does not flip prefers-color-scheme under Xephyr, so use Settings > App theme (the real user path)
    const setTheme = async (t) => {
        await win.locator('button[title="Settings"]').click()
        await win.locator('select', { has: win.locator('option[value="dark"]') }).selectOption(t)
        await win.locator('[class*=backButton]').click()
    }
    const paint = () => win.evaluate(() => {
        const parse = (s) => { const m = s.match(/[\d.]+/g).map(Number); return { rgb: m.slice(0, 3), a: m.length > 3 ? m[3] : 1 } }
        const over = (top, base) => ({ rgb: top.rgb.map((c, i) => c * top.a + base.rgb[i] * (1 - top.a)), a: 1 })
        const bgOf = (el) => { const chain = []; for (let e = el; e; e = e.parentElement) { const p = parse(getComputedStyle(e).backgroundColor); if (p.a > 0) { chain.push(p); if (p.a === 1) break } } let acc = { rgb: [255, 255, 255], a: 1 }; for (const p of chain.reverse()) acc = over(p, acc); return acc }
        const one = (sel) => { const e = document.querySelector(sel); if (!e) return null; return { color: parse(getComputedStyle(e).color).rgb, bg: bgOf(e).rgb } }
        const b = document.querySelector('.cm-content div.cm-properties')
        return { theme: document.body.getAttribute('data-theme'), key: one('.cm-property-key'), value: one('.cm-property-value'), chip: one('.cm-property-chip'), box: one('.cm-properties'),
            boxAlpha: b && parse(getComputedStyle(b).backgroundColor).a }
    })
    await check('FM-3', 'frontmatter', 'key, value, chip text and box background: text vs its background >= 4.5:1 in light and dark (box bg opaque)', async () => {
        try {
            const out = []
            for (const theme of ['light', 'dark']) {
                await setTheme(theme)
                await waitFor(() => win.evaluate((t) => document.body.getAttribute('data-theme') === t, theme), { what: `body data-theme=${theme}` })
                await caretFar()
                await waitFor(async () => (await box.count()) === 1, { what: 'box' }); await sleep(300)
                const p = await paint()
                eq(p.boxAlpha, 1, `${theme}: box background not opaque`)
                for (const k of ['key', 'value', 'chip', 'box']) {
                    assert(p[k], `${theme}/${k}: element missing`)
                    const r = ratio(p[k].color, p[k].bg); assert(r >= 4.5, `${theme}/${k}: contrast ${r.toFixed(2)} (text ${p[k].color} on ${p[k].bg.map(Math.round)})`)
                    out.push(`${theme}/${k} ${r.toFixed(1)}`)
                }
                assert(ratio(p.chip.bg, p.box.bg) > 1.05, `${theme}: chip background indistinguishable from the box`)
            }
            return out.join(', ')
        } finally { await setTheme('light').catch(() => {}) }
    })
    await check('FM-4', 'frontmatter', 'invalid YAML: div.cm-properties-error with a message and the raw text, no page error', async () => {
        const bad = join(Wf, 'fm-bad.md'); writeFileSync(bad, '---\ntitle: [unclosed\nfoo: bar: baz\n---\nBad body.\n')
        await ui.openViaDialog(app, win, bad)
        await waitFor(async () => (await ui.activeTitle(win)) === 'fm-bad.md', { what: 'tab fm-bad.md' })
        try {
            await caretFar()
            const err = win.locator('.cm-content div.cm-properties-error')
            await waitFor(async () => (await err.count()) === 1, { what: 'error box' })
            const msg = (await err.locator('.cm-properties-message').innerText()).trim(); assert(msg.length > 0, 'empty error message')
            const raw = await err.locator('.cm-properties-raw').innerText(); assert(/title: \[unclosed/.test(raw) && /foo: bar: baz/.test(raw), 'raw YAML not shown: ' + JSON.stringify(raw))
            eq(await win.locator('.cm-content hr, .cm-content .cm-hr').count(), 0, 'hr next to the error box')
            const pe = pageErrors.slice(errs0); assert(pe.length === 0, 'page errors: ' + JSON.stringify(pe.slice(0, 3)))
            return 'message: ' + msg.replace(/\s+/g, ' ').slice(0, 80)
        } finally {
            await win.keyboard.press('Control+w'); await sleep(300)
            await waitFor(async () => (await ui.activeTitle(win)) === 'fm.md', { what: 'back on fm.md' })
        }
    })
    await check('FM-5', 'frontmatter', 'File > Export to HTML of the FM-1 fixture: none of the front matter text, no <hr>, the body is there', async () => {
        await caretFar()
        const dst = join(Wf, 'fm-out.html'); await ui.stubSave(app, dst)
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to HTML', { exact: true }).click()
        await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 60000, what: 'Export to HTML file' })
        const h = readFileSync(dst, 'utf8'), b = h.slice(h.indexOf('<body'))
        for (const s of ['Sample Title', 'שלום עולם', 'alpha', 'gamma', '2026-03-05', 'nested', 'title:', 'tags:']) assert(!h.includes(s), 'front matter text leaked into the export: ' + s)
        assert(!/<hr/i.test(b), '<hr in the export body')
        assert(!/<h2/i.test(b), 'setext <h2> in the export body')
        assert(/<h1[^>]*>\s*Body Heading/.test(b) && b.includes('Body text line.'), 'body missing: ' + b.slice(0, 300).replace(/\s+/g, ' '))
    })
    await check('FM-6', 'frontmatter', '~1 MB doc starting with front matter: 20 keystrokes at the end, key-to-paint median <= 1.5 x the same doc without front matter + 50 ms (smoke check for O(doc) work per keystroke; absolute time is the app\'s large-doc cost, so a control doc sets the baseline)', async () => {
        const body = Array.from({ length: 22000 }, (_, i) => `Line ${i} lorem ipsum dolor sit amet consectetur`).join('\n') + '\n'
        const toTop = () => win.evaluate(() => { document.querySelector('.cm-scroller').scrollTop = 0 })   // the box is outside the viewport while the caret sits at the end
        const measure = async (name, head, hasFm) => {
            const p = join(Wf, name); writeFileSync(p, head + body)
            await ui.openViaDialog(app, win, p)
            await waitFor(async () => (await ui.activeTitle(win)) === name, { timeout: 60000, what: 'tab ' + name })
            await ui.focusEditor(win); await sleep(500)
            if (hasFm) await waitFor(async () => { await toTop(); await sleep(300); return (await box.count()) === 1 }, { timeout: 60000, what: 'box on ' + name })
            await win.keyboard.press('Control+End'); await sleep(300)
            await win.evaluate(() => { window.__t0 = 0; if (!window.__kd) { window.__kd = 1; document.addEventListener('keydown', () => { window.__t0 = performance.now() }, true) } })
            const times = []
            for (let i = 0; i < 24; i++) {
                await win.keyboard.press('x')
                times.push(await win.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - window.__t0))))))
            }
            const t = times.slice(4).sort((a, b) => a - b)   // first 4 are warm-up
            if (hasFm) { await waitFor(async () => { await toTop(); await sleep(300); return (await box.count()) === 1 }, { what: 'box still there after typing in the body' }); await win.keyboard.press('Control+End') }
            return { med: t[Math.floor(t.length / 2)], max: t[t.length - 1] }
        }
        const ctrl = await measure('fm-ctrl.md', 'Intro\n\n', false)
        const fm = await measure('fm-big.md', '---\ntitle: Big\ntags: [a, b]\n---\n', true)
        const info = `front matter median ${fm.med.toFixed(1)} ms (max ${fm.max.toFixed(1)}), control median ${ctrl.med.toFixed(1)} ms (max ${ctrl.max.toFixed(1)})`
        assert(fm.med <= ctrl.med * 1.5 + 50, 'keystroke-to-paint slower with front matter than without: ' + info)
        return info
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('frontmatter', e) } finally { await reap('frontmatter') }

// ---------------------------------------------------------------- scenario: sub/superscript + emoji (F6, Docs/internal/subsup-emoji-spec.md)
// Real layout, computed styles, line height, emoji font and export: what jsdom cannot cover.
if (want('subsupemoji')) try {
    const Ue = tmp('nf-se-u-'), We = tmp('nf-se-w-'); cleanup.push(Ue, We)
    const { app, win } = await L(Ue)
    const errs0 = pageErrors.length
    const f = join(We, 'se.md')
    writeFileSync(f, 'Plain body line here.\n\nH~2~O and E=mc^2^\n\n:smile: :+1: :t-rex: 12:100:45 a:smile:b\n\nשלום H~2~O :smile: x^2^ עולם\n\n~a~ and ~~del~~\n\nTail plain line.\n')
    await ui.openViaDialog(app, win, f)
    await waitFor(async () => (await ui.activeTitle(win)) === 'se.md', { what: 'tab se.md' })
    const caretFar = async () => { await ui.focusEditor(win); await win.keyboard.press('Control+End') }
    const sub = win.locator('.cm-content .cm-subscript'), sup = win.locator('.cm-content .cm-superscript')

    await check('SE-1', 'subsupemoji', 'H~2~O and E=mc^2^ with the caret elsewhere: .cm-subscript/.cm-superscript exist, bottom edge >= 1 px lower (sub) / higher (sup) than the adjacent plain glyph, font-size smaller than body, marks hidden, the line is at most 5% taller than a plain body line and keeps its height (+-1 px) with the caret on it (raw)', async () => {
        await caretFar()
        await waitFor(async () => (await sub.count()) > 0 && (await sup.count()) > 0, { what: 'sub and sup nodes' })
        const r = await win.evaluate(() => {
            const lines = [...document.querySelectorAll('.cm-content .cm-line')]
            const plain = lines.find(l => /Plain body line/.test(l.innerText)), fx = lines.find(l => /E=mc/.test(l.innerText))
            const s = fx.querySelector('.cm-subscript'), p = fx.querySelector('.cm-superscript'), cs = (e) => getComputedStyle(e)
            // plain neighbour = last visible char before the node on the same line (bottom edge of its glyph box)
            const prevCharBottom = (el) => { const tw = document.createTreeWalker(el.closest('.cm-line'), NodeFilter.SHOW_TEXT); let ref = null; for (let t = tw.nextNode(); t; t = tw.nextNode()) { if (!t.length || el.contains(t) || !(el.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING)) continue; const rg = document.createRange(); rg.setStart(t, t.length - 1); rg.setEnd(t, t.length); const b = rg.getBoundingClientRect(); if (b.width > 0) ref = b.bottom } return ref }   // last visible char before the node (hidden ~ / ^ marks have no width)
            const bottom = (e) => e.getBoundingClientRect().bottom
            return { subBot: bottom(s), supBot: bottom(p), subRef: prevCharBottom(s), supRef: prevCharBottom(p), subFs: parseFloat(cs(s).fontSize), supFs: parseFloat(cs(p).fontSize), bodyFs: parseFloat(cs(plain).fontSize),
                subText: s.textContent, supText: p.textContent, lineText: fx.innerText, plainH: plain.getBoundingClientRect().height, fxH: fx.getBoundingClientRect().height }
        })
        // visual contract (holds for vertical-align: sub|super or a relative-offset technique): sub drops below, sup rises above the plain glyph next to it
        assert(r.subRef !== null && r.supRef !== null, 'no plain text node before the sub/sup node to compare with')
        // edges, not centres: a smaller glyph on the baseline already has a lower centre; its bottom edge is only lower than the neighbour's if it really dropped
        assert(r.subBot >= r.subRef + 1, `subscript bottom not >= 1 px below its plain neighbour's: ${r.subBot.toFixed(2)} vs ${r.subRef.toFixed(2)}`)
        assert(r.supBot <= r.supRef - 1, `superscript bottom not >= 1 px above its plain neighbour's: ${r.supBot.toFixed(2)} vs ${r.supRef.toFixed(2)}`)
        assert(r.subFs < r.bodyFs && r.supFs < r.bodyFs, `font-size not smaller than body: sub ${r.subFs} sup ${r.supFs} body ${r.bodyFs}`)
        eq(r.subText, '2', 'subscript content'); eq(r.supText, '2', 'superscript content')
        assert(!r.lineText.includes('~') && !r.lineText.includes('^'), 'marks visible with the caret elsewhere: ' + JSON.stringify(r.lineText))
        const info = `plain line ${r.plainH.toFixed(2)} px, sub/sup line ${r.fxH.toFixed(2)} px (x${(r.fxH / r.plainH).toFixed(3)}), sub bottom ${(r.subBot - r.subRef).toFixed(2)} px below / sup bottom ${(r.subRef && r.supRef - r.supBot).toFixed(2)} px above its plain neighbour`
        assert(r.fxH <= r.plainH * 1.05, 'sub/sup line more than 5% taller than a plain line: ' + info)
        // caret inside the ~2~ run, then inside the ^2^ run (raw marks shown): the line must keep its height, or the text below jumps
        const lh = () => win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].find(l => /^H.?2.?O and/.test(l.innerText)).getBoundingClientRect().height)
        const rawText = () => win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].find(l => /^H.?2.?O and/.test(l.innerText)).innerText)
        await win.locator('.cm-content .cm-line', { hasText: /^H.?2.?O and/ }).first().click({ position: { x: 2, y: 8 } })
        await win.keyboard.press('Home'); await win.keyboard.press('ArrowRight'); await win.keyboard.press('ArrowRight')
        await waitFor(async () => (await rawText()).includes('H~2~O'), { what: 'raw ~2~ with the caret inside' }); await sleep(200)
        const subRawH = await lh()
        await win.keyboard.press('End'); await win.keyboard.press('ArrowLeft')
        await waitFor(async () => (await rawText()).includes('mc^2^') && !(await rawText()).includes('~'), { what: 'raw ^2^ with the caret inside' }); await sleep(200)
        const supRawH = await lh()
        const info2 = info + `, raw ~2~ ${subRawH.toFixed(2)} px, raw ^2^ ${supRawH.toFixed(2)} px`
        assert(Math.abs(subRawH - r.fxH) <= 1 && Math.abs(supRawH - r.fxH) <= 1, 'line height changes when the caret enters it (text below jumps): ' + info2)
        await win.keyboard.press('Control+End')
        await win.screenshot({ path: join(shots, `${target}-subsup.png`) }).catch(() => {})
        return info2
    })
    await check('SE-2', 'subsupemoji', 'click into H~2~O: raw ~2~ shows; caret away: renders again', async () => {
        await caretFar()
        await waitFor(async () => (await sub.count()) > 0, { what: 'sub rendered' })
        await win.locator('.cm-content .cm-line', { hasText: /^H.?2.?O and/ }).first().click({ position: { x: 2, y: 8 } })
        await win.keyboard.press('Home'); await win.keyboard.press('ArrowRight'); await win.keyboard.press('ArrowRight')
        await waitFor(() => win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].some(l => l.innerText.includes('H~2~O'))), { what: 'raw H~2~O with the caret inside' })
        await win.keyboard.press('Control+End')
        await waitFor(() => win.evaluate(() => { const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /E=mc/.test(x.innerText)); return !!l && !l.innerText.includes('~') && !!l.querySelector('.cm-subscript') }), { what: 'H~2~O rendered again' })
    })
    await check('SE-3', 'subsupemoji', ':smile: :+1: :t-rex: 12:100:45 a:smile:b: exactly 3 span.cm-emoji (role=img, aria-labels smile,+1,t-rex, text 😄 👍 🦖), the rest literal, glyph width > 0', async () => {
        await caretFar()
        await waitFor(async () => (await win.locator('.cm-content span.cm-emoji').count()) >= 3, { what: 'emoji widgets' })
        const r = await win.evaluate(() => {
            const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /12:100:45/.test(x.innerText))
            const es = [...l.querySelectorAll('span.cm-emoji')]
            return { n: es.length, labels: es.map(e => e.getAttribute('aria-label')), roles: es.map(e => e.getAttribute('role')), texts: es.map(e => e.textContent), widths: es.map(e => e.getBoundingClientRect().width), line: l.innerText }
        })
        eq(r.n, 3, 'span.cm-emoji count on the line'); eq(r.labels.join(','), 'smile,+1,t-rex', 'aria-labels')
        assert(r.roles.every(x => x === 'img'), 'roles: ' + JSON.stringify(r.roles)); eq(r.texts.join(' '), '😄 👍 🦖', 'emoji text')
        assert(r.line.includes('12:100:45') && r.line.includes('a:smile:b'), 'literal text changed: ' + JSON.stringify(r.line))
        assert(!r.line.includes(':smile: ') && !r.line.includes(':t-rex:') && !r.line.includes(':+1:'), 'raw shortcode still shown: ' + JSON.stringify(r.line))
        assert(r.widths.every(w => w > 0), 'emoji glyph has no width (no emoji font?): ' + JSON.stringify(r.widths))
        return 'emoji widths ' + r.widths.map(w => w.toFixed(1)).join('/') + ' px'
    })
    await check('SE-4', 'subsupemoji', 'Hebrew line with H~2~O, :smile: and x^2^: line is right-to-left, sub/sup/emoji render, no page error', async () => {
        await caretFar()
        await waitFor(() => win.evaluate(() => { const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /שלום/.test(x.innerText)); return !!l && !!l.querySelector('.cm-subscript') && !!l.querySelector('.cm-superscript') && !!l.querySelector('span.cm-emoji') }), { what: 'Hebrew line rendered' })
        const r = await win.evaluate(() => { const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /שלום/.test(x.innerText)); return { dir: getComputedStyle(l).direction, matchesRtl: l.matches(':dir(rtl)'), text: l.innerText, emoji: l.querySelector('span.cm-emoji').textContent } })
        assert(r.dir === 'rtl' || r.matchesRtl, 'line not rtl: ' + JSON.stringify(r))
        eq(r.emoji, '😄', 'emoji'); assert(r.text.includes('שלום') && r.text.includes('עולם') && r.text.indexOf('שלום') < r.text.indexOf('עולם'), 'Hebrew text changed: ' + JSON.stringify(r.text))
        assert(!/[~^:]/.test(r.text), 'raw marks visible: ' + JSON.stringify(r.text))
        const pe = pageErrors.slice(errs0); assert(pe.length === 0, 'page errors: ' + JSON.stringify(pe.slice(0, 3)))
    })
    await check('SE-5', 'subsupemoji', 'File > Export to HTML: <sub>2</sub>, <sup>2</sup>, 😄 👍 🦖, literal 12:100:45 and a:smile:b, no <del> for single ~a~, ~~del~~ stays <del>', async () => {
        await caretFar()
        const dst = join(We, 'se-out.html'); await ui.stubSave(app, dst)
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to HTML', { exact: true }).click()
        await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 60000, what: 'Export to HTML file' })
        const h = readFileSync(dst, 'utf8'), b = h.slice(h.indexOf('<body'))
        for (const s of ['<sub>2</sub>', '<sup>2</sup>', '😄', '👍', '🦖', '12:100:45', 'a:smile:b']) assert(b.includes(s), 'export missing ' + s + ': ' + b.slice(0, 400).replace(/\s+/g, ' '))
        assert(!/<del>\s*a\s*<\/del>/.test(b), 'single ~a~ became <del>')
        assert(/<del>\s*del\s*<\/del>/.test(b), '~~del~~ is not <del>')
        eq((b.match(/<del>/g) || []).length, 1, '<del> count')
        assert(!b.includes(':smile: ') && !b.includes(':t-rex:'), 'raw shortcode left in export')
    })
    await check('SE-6', 'subsupemoji', 'computed colour of .cm-subscript / .cm-superscript equals the body text colour in light and dark', async () => {
        const setTheme = async (t) => {   // Settings > App theme (nativeTheme does not flip prefers-color-scheme under Xephyr)
            await win.locator('button[title="Settings"]').click()
            await win.locator('select', { has: win.locator('option[value="dark"]') }).selectOption(t)
            await win.locator('[class*=backButton]').click()
        }
        try {
            const out = []
            for (const theme of ['light', 'dark']) {
                await setTheme(theme)
                await waitFor(() => win.evaluate((t) => document.body.getAttribute('data-theme') === t, theme), { what: `body data-theme=${theme}` })
                await caretFar()
                await waitFor(async () => (await sub.count()) > 0 && (await sup.count()) > 0, { what: 'sub/sup rendered' }); await sleep(300)
                const c = await win.evaluate(() => { const lines = [...document.querySelectorAll('.cm-content .cm-line')], plain = lines.find(l => /Plain body line/.test(l.innerText)); return { body: getComputedStyle(plain).color, sub: getComputedStyle(document.querySelector('.cm-subscript')).color, sup: getComputedStyle(document.querySelector('.cm-superscript')).color } })
                eq(c.sub, c.body, `${theme}: subscript colour`); eq(c.sup, c.body, `${theme}: superscript colour`)
                out.push(`${theme} ${c.body}`)
            }
            return out.join(', ')
        } finally { await setTheme('light').catch(() => {}) }
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('subsupemoji', e) } finally { await reap('subsupemoji') }

// ---------------------------------------------------------------- scenario: table cells (B12, Docs/internal/table-cells-spec.md)
// Real layout, computed styles, MathJax, link click and the keyboard: what jsdom cannot cover.
if (want('tablecells')) try {
    const Ut = tmp('nf-tc-u-'), Wt = tmp('nf-tc-w-'); cleanup.push(Ut, Wt)
    const { app, win } = await L(Ut)
    const errs0 = pageErrors.length
    const f = join(Wt, 'tc.md')
    writeFileSync(f, 'Intro[^a] paragraph.\n\n| Head A | Head B |\n|---|---|\n| plain | plain |\n| H~2~O | x^2^ |\n| $x^2$ | plain |\n| :smile: | [^b] |\n| ^[inline] | ==hi== |\n| **bold [link *em*](https://example.com)** | שלום עולם |\n\n[^a]: note a\n\n[^b]: note b\n')
    await ui.openViaDialog(app, win, f)
    await waitFor(async () => (await ui.activeTitle(win)) === 'tc.md', { what: 'tab tc.md' })
    const caretFar = async () => { await win.locator('.cm-content .cm-line').last().click({ position: { x: 400, y: 2 } }); await win.keyboard.press('Control+End') }   // not ui.focusEditor: it clicks the middle of .cm-content, which is the table widget here (mousedown there moves the caret into the table without focusing the editor)
    const tbl = win.locator('.cm-content .cm-table-widget')
    const tableReady = async () => {
        await caretFar()
        try { await waitFor(async () => (await tbl.count()) === 1 && (await tbl.locator('svg').count()) > 0, { timeout: 30000, what: 'table widget with the MathJax svg' }) }
        catch (e) { throw new Error(e.message + ' | ' + await win.evaluate(() => JSON.stringify({ widgets: document.querySelectorAll('.cm-table-widget').length, svg: document.querySelectorAll('.cm-table-widget svg').length, math: [...document.querySelectorAll('.cm-table-widget .cm-math')].map(m => m.className + ' ' + m.innerHTML.slice(0, 80)), lines: [...document.querySelectorAll('.cm-content .cm-line')].map(l => l.innerText).slice(0, 14) }))) }
    }
    const lum = (c) => { const v = c.map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] }
    const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
    const setTheme = async (t) => {   // Settings > App theme (nativeTheme does not flip prefers-color-scheme under Xephyr)
        await win.locator('button[title="Settings"]').click()
        await win.locator('select', { has: win.locator('option[value="dark"]') }).selectOption(t)
        await win.locator('[class*=backButton]').click()
    }

    await check('TC-1', 'tablecells', 'caret outside: table widget has a real MathJax svg, sub/sup lowered/raised (edge vs plain neighbour), 😄 as span.cm-emoji, footnote refs 2 and 3 next to the paragraph\'s 1, .cm-highlight with a non-transparent background, no raw $ ~ ^ :smile: ==', async () => {
        await tableReady()
        const r = await win.evaluate(() => {
            const t = document.querySelector('.cm-table-widget'), cs = (e) => getComputedStyle(e)
            const prevCharBottom = (el) => { const tw = document.createTreeWalker(el.closest('td'), NodeFilter.SHOW_TEXT); let ref = null; for (let n = tw.nextNode(); n; n = tw.nextNode()) { if (!n.length || el.contains(n) || !(el.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING)) continue; const rg = document.createRange(); rg.setStart(n, n.length - 1); rg.setEnd(n, n.length); const b = rg.getBoundingClientRect(); if (b.width > 0) ref = b.bottom } return ref }
            const s = t.querySelector('.cm-subscript'), p = t.querySelector('.cm-superscript'), hl = t.querySelector('.cm-highlight'), mathCell = [...t.querySelectorAll('td')].find(c => c.querySelector('svg'))
            const body = document.querySelector('.cm-content .cm-line')
            return {
                svgPaths: mathCell ? mathCell.querySelectorAll('svg path').length : 0, mjxErr: !!t.querySelector('[data-mjx-error]'), loading: !!t.querySelector('.cm-math-loading'),
                subBot: s?.getBoundingClientRect().bottom, supBot: p?.getBoundingClientRect().bottom, subRef: s && prevCharBottom(s), supRef: p && prevCharBottom(p),
                subFs: s && parseFloat(cs(s).fontSize), supFs: p && parseFloat(cs(p).fontSize), bodyFs: parseFloat(cs(body).fontSize), subText: s?.textContent, supText: p?.textContent,
                emoji: [...t.querySelectorAll('span.cm-emoji')].map(e => ({ t: e.textContent, role: e.getAttribute('role'), label: e.getAttribute('aria-label'), w: e.getBoundingClientRect().width })),
                tableFn: [...t.querySelectorAll('.cm-footnote-ref')].map(e => e.textContent),
                paraFn: [...document.querySelectorAll('.cm-content .cm-footnote-ref')].filter(e => !e.closest('.cm-table-widget')).map(e => e.textContent),
                hlBg: hl && cs(hl).backgroundColor, hlText: hl?.textContent, text: t.innerText,
            }
        })
        assert(r.svgPaths >= 1 && !r.mjxErr && !r.loading, 'math cell has no real svg: ' + JSON.stringify({ paths: r.svgPaths, err: r.mjxErr, loading: r.loading }))
        assert(r.subRef !== null && r.supRef !== null && r.subBot != null, 'no sub/sup node or no plain text before it to compare with')
        assert(r.subBot >= r.subRef + 1, `subscript bottom not >= 1 px below its plain neighbour's: ${r.subBot.toFixed(2)} vs ${r.subRef.toFixed(2)}`)
        assert(r.supBot <= r.supRef - 1, `superscript bottom not >= 1 px above its plain neighbour's: ${r.supBot.toFixed(2)} vs ${r.supRef.toFixed(2)}`)
        assert(r.subFs < r.bodyFs && r.supFs < r.bodyFs, `font-size not smaller than body: sub ${r.subFs} sup ${r.supFs} body ${r.bodyFs}`)
        eq(r.subText, '2', 'subscript content'); eq(r.supText, '2', 'superscript content')
        eq(r.emoji.length, 1, 'span.cm-emoji count in the table'); eq(r.emoji[0].t, '😄', 'emoji text'); eq(r.emoji[0].role, 'img', 'emoji role'); eq(r.emoji[0].label, 'smile', 'emoji aria-label')
        assert(r.emoji[0].w > 0, 'emoji glyph has no width')
        eq(r.paraFn, ['1'], 'paragraph footnote number'); eq(r.tableFn, ['2', '3'], 'table footnote numbers')
        assert(r.hlBg && !/^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)$/.test(r.hlBg) && r.hlBg !== 'transparent', '.cm-highlight background is transparent: ' + r.hlBg); eq(r.hlText, 'hi', 'highlight text')
        for (const s of ['$', '~', '^', ':smile:', '==']) assert(!r.text.includes(s), `raw ${s} visible in the table: ` + JSON.stringify(r.text))
        await win.screenshot({ path: join(shots, `${target}-tablecells.png`) }).catch(() => {})
        return `footnotes para ${r.paraFn} / table ${r.tableFn}, highlight bg ${r.hlBg}, sub ${(r.subBot - r.subRef).toFixed(2)} px below / sup ${(r.supRef - r.supBot).toFixed(2)} px above neighbour`
    })
    await check('TC-2', 'tablecells', 'row heights: sub/sup row at most 5% taller than the plain row; the math, emoji+footnote and highlight+footnote rows at most 30% taller (numbers reported)', async () => {
        await tableReady(); await sleep(300)
        const r = await win.evaluate(() => {
            const rows = [...document.querySelectorAll('.cm-table-widget tbody tr')], h = (re) => { const t = rows.find(x => re.test(x.textContent)); return t ? t.getBoundingClientRect().height : null }
            return { plain: rows[0].getBoundingClientRect().height, subsup: h(/H2O/), math: rows.find(x => x.querySelector('svg'))?.getBoundingClientRect().height ?? null, emoji: h(/😄/), hl: h(/hi/) }
        })
        const rel = (k) => `${k} ${r[k]?.toFixed(2)} px (x${(r[k] / r.plain).toFixed(3)})`
        const info = `plain ${r.plain.toFixed(2)} px, ` + ['subsup', 'math', 'emoji', 'hl'].map(rel).join(', ')
        for (const k of ['subsup', 'math', 'emoji', 'hl']) assert(r[k] != null, 'row not found: ' + k + ' | ' + info)
        assert(r.subsup <= r.plain * 1.05, 'sub/sup row more than 5% taller than the plain row: ' + info)
        for (const k of ['math', 'emoji', 'hl']) assert(r[k] <= r.plain * 1.3, `${k} row more than 30% taller than the plain row: ` + info)
        return info
    })
    await check('TC-3', 'tablecells', 'table-cell links open on Ctrl/Cmd+click only (#131): a plain click on the <em> inside the cell link puts the caret in the table (raw table shown) and does not call openExternal; after the widget returns, Ctrl+click opens https://example.com', async () => {
        await tableReady()
        await app.evaluate(({ shell }) => { globalThis.__ext = []; shell.openExternal = async (u) => { globalThis.__ext.push(u) } })
        const a = tbl.locator('a'); eq(await a.count(), 1, 'link count'); eq(await a.getAttribute('href'), 'https://example.com', 'link href')
        const em = tbl.locator('a em'); eq(await em.count(), 1, 'em inside the link')
        await em.click(); await sleep(700)
        const plain = await app.evaluate(() => globalThis.__ext)
        eq(plain.length, 0, 'plain click must not call openExternal, got ' + JSON.stringify(plain))
        await waitFor(async () => (await tbl.count()) === 0 && await win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].some(l => l.innerText.includes('| plain |'))), { what: 'raw table (caret in the table) after a plain click on the em' })
        // control: a plain cell click also shows the raw table; then restore the widget
        await caretFar(); await tableReady()
        await tbl.locator('a em').click({ modifiers: ['Control'] })
        await waitFor(async () => openedUrl(await app.evaluate(() => globalThis.__ext), 'https://example.com'), { what: 'Ctrl+click opens https://example.com' })
        const ext = await app.evaluate(() => globalThis.__ext)
        return 'plain ' + JSON.stringify(plain) + ', ctrl ' + JSON.stringify(ext)
    })
    await check('TC-4', 'tablecells', 'type a new ref [^c] in the paragraph and its definition at the end: with the caret off the table its footnote numbers shift to 3 and 4 and the paragraph numbers are 1 and 2', async () => {
        await tableReady()
        await win.locator('.cm-content .cm-line', { hasText: 'paragraph' }).first().click(); await win.keyboard.press('End')
        await win.keyboard.type('[^c]')
        await win.keyboard.press('Control+End'); await win.keyboard.type('\n[^c]: note c\n')
        await caretFar()
        await waitFor(async () => (await tbl.count()) === 1 && (await tbl.locator('.cm-footnote-ref').allInnerTexts()).join() === '3,4', { what: 'table footnote numbers 3,4' })
        const para = await win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-footnote-ref')].filter(e => !e.closest('.cm-table-widget')).map(e => e.textContent))
        eq(para.slice(0, 2), ['1', '2'], 'paragraph footnote numbers')
        return 'paragraph ' + para + ', table ' + (await tbl.locator('.cm-footnote-ref').allInnerTexts())
    })
    await check('TC-5', 'tablecells', 'contrast of .cm-highlight text on its (composited) background in the table >= 4.5:1 in light and dark', async () => {
        try {
            const out = []
            for (const theme of ['light', 'dark']) {
                await setTheme(theme)
                await waitFor(() => win.evaluate((t) => document.body.getAttribute('data-theme') === t, theme), { what: `body data-theme=${theme}` })
                await tableReady(); await sleep(300)
                const p = await win.evaluate(() => {
                    const parse = (s) => { const m = s.match(/[\d.]+/g).map(Number); return { rgb: m.slice(0, 3), a: m.length > 3 ? m[3] : 1 } }
                    const over = (top, under) => top.rgb.map((c, i) => c * top.a + under[i] * (1 - top.a))
                    const hl = document.querySelector('.cm-table-widget .cm-highlight')
                    const chain = []; for (let e = hl; e; e = e.parentElement) chain.push(parse(getComputedStyle(e).backgroundColor))
                    let under = [255, 255, 255]; for (const c of chain.slice(1).reverse()) under = over(c, under)
                    return { color: parse(getComputedStyle(hl).color).rgb, bg: over(chain[0], under), rawBg: getComputedStyle(hl).backgroundColor, rawColor: getComputedStyle(hl).color }
                })
                const r = ratio(p.color, p.bg)
                out.push(`${theme} ${r.toFixed(2)} (text ${p.rawColor} on ${p.rawBg} = ${p.bg.map(Math.round)})`)
                if (r < 4.5) throw new Error(`${theme}: contrast ${r.toFixed(2)} < 4.5 (${out.join(', ')})`)
            }
            return out.join(', ')
        } finally { await setTheme('light').catch(() => {}) }
    })
    await check('TC-7', 'tablecells', 'editor blurred, plain click on a table cell: the raw table shows, the editor takes focus, and a typed character lands in the document at the table (then undone)', async () => {
        await tableReady()
        await win.locator('button[title="Settings"]').focus()   // real focus elsewhere: a bare blur() lets the editor take focus back on its own
        assert(await win.evaluate(() => !document.activeElement?.closest('.cm-content')), 'setup: editor still focused after blur')
        await tbl.locator('td', { hasText: /^plain$/ }).first().click()
        await waitFor(async () => (await tbl.count()) === 0 && await win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].some(l => l.innerText.includes('| plain |'))), { what: 'raw table after a plain cell click' })
        const focused = await win.evaluate(() => !!document.activeElement?.closest('.cm-content'))
        await win.keyboard.type('Z'); await sleep(300)
        const lines = () => win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map(l => l.innerText))
        const hit = (await lines()).some(l => /^Z\|\s*Head A/.test(l))
        try { assert(focused, 'editor not focused after the cell click (typing goes nowhere)'); assert(hit, 'typed Z did not land at the table: ' + JSON.stringify((await lines()).slice(0, 6))) }
        finally { if (hit) { await win.keyboard.press('Control+z'); await sleep(300) } }
        assert(!(await lines()).some(l => /^Z\|/.test(l)), 'undo left the Z behind')
        await tableReady()
        return 'focused after click: ' + focused + ', Z landed at the table start'
    })
    await check('TC-6', 'tablecells', 'Hebrew cell stays right-to-left (שלום drawn right of עולם, cell text intact); no page errors through the whole scenario', async () => {
        await tableReady()
        const r = await win.evaluate(() => {
            const td = [...document.querySelectorAll('.cm-table-widget td')].find(c => /שלום/.test(c.textContent)), n = td.firstChild
            const box = (a, b) => { const rg = document.createRange(); rg.setStart(n, a); rg.setEnd(n, b); return rg.getBoundingClientRect() }
            const t = n.textContent, i = t.indexOf('עולם'), j = t.indexOf('שלום')
            return { text: td.textContent, dir: getComputedStyle(td).direction, firstX: box(j, j + 4).left, secondX: box(i, i + 4).left }
        })
        eq(r.text, 'שלום עולם', 'Hebrew cell text')
        assert(r.firstX > r.secondX, `Hebrew words not laid out right-to-left: שלום x=${r.firstX} עולם x=${r.secondX}`)
        const pe = pageErrors.slice(errs0); assert(pe.length === 0, 'page errors: ' + JSON.stringify(pe.slice(0, 3)))
        return `cell direction ${r.dir}, שלום x ${r.firstX.toFixed(1)} > עולם x ${r.secondX.toFixed(1)}`
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('tablecells', e) } finally { await reap('tablecells') }

// ---------------------------------------------------------------- scenario: safe HTML tags (F7, Docs/internal/html-tags-spec.md)
// Real layout, computed styles, caret reveal, export file: what jsdom cannot cover.
if (want('htmltags')) try {
    const Uh = tmp('nf-ht-u-'), Wh = tmp('nf-ht-w-'); cleanup.push(Uh, Wh)
    const { app, win } = await L(Uh)
    const errs0 = pageErrors.length
    const f = join(Wh, 'ht.md')
    const PARA = 'Press <kbd>Ctrl</kbd>+<kbd style="color:red" onclick="x()">C</kbd>, <mark>marked</mark>, <u>under</u>, <ins>added</ins>, <small>small</small>, <abbr title="HyperText Markup Language">HTML</abbr>, H<sub>2</sub>O, x<sup>2</sup>.'
    const HEB = 'שלום <kbd>מקש</kbd> ו<mark>סימון</mark> עולם'
    const DET = '<details><summary>S</summary>body</details>'
    writeFileSync(f, `Plain body line here.\n\n${PARA}\n\n${HEB}\n\n${DET}\n\n| Head A | Head B |\n|---|---|\n| <kbd>K</kbd> | plain |\n\n<script>x()</script>\n\nTail plain line.\n`)
    await ui.openViaDialog(app, win, f)
    await waitFor(async () => (await ui.activeTitle(win)) === 'ht.md', { what: 'tab ht.md' })
    const caretFar = async () => { await win.locator('.cm-content .cm-line').last().click({ position: { x: 400, y: 2 } }); await win.keyboard.press('Control+End') }   // not ui.focusEditor: it clicks the middle of .cm-content, which may be the table widget
    const paraLine = () => win.locator('.cm-content .cm-line', { hasText: /^Press / }).first()
    const rendered = async () => { await caretFar(); await waitFor(() => win.evaluate(() => { const l = [...document.querySelectorAll('.cm-content .cm-line')].find(x => /^Press /.test(x.innerText)); return !!l && !!l.querySelector('.cm-html-kbd') && !!l.querySelector('.cm-html-abbr') && !!l.querySelector('.cm-superscript') && !l.innerText.includes('<') && !!document.querySelector('.cm-table-widget .cm-html-kbd') }), { what: 'tags rendered with the caret elsewhere' }) }
    const lum = (c) => { const v = c.map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] }
    const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
    const setTheme = async (t) => {   // Settings > App theme (nativeTheme does not flip prefers-color-scheme under Xephyr)
        await win.locator('button[title="Settings"]').click()
        await win.locator('select', { has: win.locator('option[value="dark"]') }).selectOption(t)
        await win.locator('[class*=backButton]').click()
    }
    const lineH = (re) => win.evaluate((s) => [...document.querySelectorAll('.cm-content .cm-line')].find(l => new RegExp(s).test(l.innerText)).getBoundingClientRect().height, re.source)
    // caret inside the first <kbd>Ctrl</kbd>: Home, 6 x Right reaches the tag start (touching: raw), 6 more lands inside Ctrl
    const caretInKbd = async () => {
        await paraLine().click({ position: { x: 2, y: 8 } }); await win.keyboard.press('Home')
        for (let i = 0; i < 6; i++) await win.keyboard.press('ArrowRight')
        await waitFor(() => win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].some(l => l.innerText.includes('<kbd>Ctrl</kbd>'))), { what: 'raw <kbd>Ctrl</kbd> with the caret touching it' })
        for (let i = 0; i < 6; i++) await win.keyboard.press('ArrowRight')
        await sleep(200)
    }

    await check('HT-1', 'htmltags', 'caret elsewhere: no tag text visible; .cm-html-kbd has a non-transparent background, a visible border and a colour (light-theme kbd colour equals the body colour, so no inequality is asserted; a style="color:red" in the source is ignored, no onclick/style attribute applied); .cm-highlight covers "marked"; u and ins underlined; small smaller than body; abbr title = "HyperText Markup Language"; sub lowered / sup raised vs the plain neighbour', async () => {
        await rendered()
        const r = await win.evaluate(() => {
            const fx = [...document.querySelectorAll('.cm-content .cm-line')].find(l => /^Press /.test(l.innerText)), plain = [...document.querySelectorAll('.cm-content .cm-line')].find(l => /Plain body line/.test(l.innerText)), cs = (e) => getComputedStyle(e)
            const prevCharBottom = (el) => { const tw = document.createTreeWalker(el.closest('.cm-line'), NodeFilter.SHOW_TEXT); let ref = null; for (let t = tw.nextNode(); t; t = tw.nextNode()) { if (!t.length || el.contains(t) || !(el.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING)) continue; const rg = document.createRange(); rg.setStart(t, t.length - 1); rg.setEnd(t, t.length); const b = rg.getBoundingClientRect(); if (b.width > 0) ref = b.bottom } return ref }
            const q = (s) => fx.querySelector(s), kbds = [...fx.querySelectorAll('.cm-html-kbd')], s = q('.cm-subscript'), p = q('.cm-superscript')
            return {
                text: fx.innerText, kbdTexts: kbds.map(k => k.textContent), kbdBg: kbds.map(k => cs(k).backgroundColor), kbdColor: kbds.map(k => cs(k).color), kbdBorderW: kbds.map(k => cs(k).borderTopWidth + '/' + cs(k).borderBottomWidth), kbdBorderC: kbds.map(k => cs(k).borderTopColor), kbdBorderS: kbds.map(k => cs(k).borderTopStyle),
                bodyColor: cs(plain).color, attrs: [...fx.querySelectorAll('*')].filter(e => e.hasAttribute('onclick') || e.hasAttribute('style')).length, hl: q('.cm-highlight')?.textContent,
                u: q('.cm-html-u') && [q('.cm-html-u').textContent, cs(q('.cm-html-u')).textDecorationLine], ins: q('.cm-html-ins') && [q('.cm-html-ins').textContent, cs(q('.cm-html-ins')).textDecorationLine],
                smallFs: q('.cm-html-small') && parseFloat(cs(q('.cm-html-small')).fontSize), smallText: q('.cm-html-small')?.textContent, bodyFs: parseFloat(cs(plain).fontSize),
                abbr: q('.cm-html-abbr') && [q('.cm-html-abbr').textContent, q('.cm-html-abbr').getAttribute('title')],
                subBot: s?.getBoundingClientRect().bottom, supBot: p?.getBoundingClientRect().bottom, subRef: s && prevCharBottom(s), supRef: p && prevCharBottom(p), subText: s?.textContent, supText: p?.textContent,
            }
        })
        for (const t of ['<', '>', 'kbd>', 'mark>', 'onclick', 'color:red', 'title=']) assert(!r.text.includes(t), `tag/attr text "${t}" visible with the caret elsewhere: ` + JSON.stringify(r.text))
        eq(r.kbdTexts, ['Ctrl', 'C'], '.cm-html-kbd contents')
        for (const bg of r.kbdBg) assert(bg !== 'transparent' && !/^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)$/.test(bg), '.cm-html-kbd background transparent: ' + JSON.stringify(r.kbdBg))
        assert(r.kbdBorderW.every(w => w.split('/').every(x => parseFloat(x) >= 1)) && r.kbdBorderS.every(x => x !== 'none' && x !== 'hidden') && r.kbdBorderC.every(c => !/,\s*0\)$/.test(c)), 'kbd border not visible: ' + JSON.stringify([r.kbdBorderW, r.kbdBorderS, r.kbdBorderC]))
        eq(r.kbdColor[0], r.kbdColor[1], 'both kbd colours (source style="color:red" must be ignored)')
        assert(!/255,\s*0,\s*0/.test(r.kbdColor[1]), 'kbd took the source style colour: ' + r.kbdColor[1]); eq(r.attrs, 0, 'elements with onclick/style attributes in the line')
        eq(r.hl, 'marked', '.cm-highlight text')
        eq(r.u?.[0], 'under', 'u text'); assert(r.u[1].includes('underline'), 'u not underlined: ' + r.u[1])
        eq(r.ins?.[0], 'added', 'ins text'); assert(r.ins[1].includes('underline'), 'ins not underlined: ' + r.ins[1])
        eq(r.smallText, 'small', 'small text'); assert(r.smallFs < r.bodyFs, `small font-size not smaller than body: ${r.smallFs} vs ${r.bodyFs}`)
        eq(r.abbr?.[0], 'HTML', 'abbr text'); eq(r.abbr[1], 'HyperText Markup Language', 'abbr title')
        assert(r.subRef !== null && r.supRef !== null && r.subBot != null && r.supBot != null, 'no sub/sup node or plain text before it to compare with')
        assert(r.subBot >= r.subRef + 1, `subscript bottom not >= 1 px below its plain neighbour's: ${r.subBot.toFixed(2)} vs ${r.subRef.toFixed(2)}`)
        assert(r.supBot <= r.supRef - 1, `superscript bottom not >= 1 px above its plain neighbour's: ${r.supBot.toFixed(2)} vs ${r.supRef.toFixed(2)}`)
        eq(r.subText, '2', 'sub text'); eq(r.supText, '2', 'sup text')
        await win.screenshot({ path: join(shots, `${target}-htmltags.png`) }).catch(() => {})
        return `kbd bg ${r.kbdBg[0]} border ${r.kbdBorderW[0]} ${r.kbdBorderC[0]} colour ${r.kbdColor[0]} (body ${r.bodyColor}), small ${r.smallFs}px vs body ${r.bodyFs}px, sub ${(r.subBot - r.subRef).toFixed(2)} px below / sup ${(r.supRef - r.supBot).toFixed(2)} px above neighbour`
    })
    await check('HT-2', 'htmltags', 'line height of the tag line is at most 5% above a plain line and stays the same (+-1 px) with the caret inside <kbd>Ctrl</kbd> (raw)', async () => {
        await rendered(); await sleep(200)
        const plainH = await lineH(/Plain body line/), fxH = await lineH(/^Press /)
        const info = `plain ${plainH.toFixed(2)} px, tag line ${fxH.toFixed(2)} px (x${(fxH / plainH).toFixed(3)})`
        assert(fxH <= plainH * 1.05, 'tag line more than 5% taller than a plain line: ' + info)
        await caretInKbd()
        const rawH = await lineH(/^Press /)
        assert(Math.abs(rawH - fxH) <= 1, `line height changes when the caret enters it (text below jumps): ${info}, caret on line ${rawH.toFixed(2)} px`)
        return info + `, caret on line ${rawH.toFixed(2)} px`
    })
    await check('HT-3', 'htmltags', 'caret inside <kbd>Ctrl</kbd>: raw <kbd> and </kbd> show wrapped in cm-faint-syntax; the other pairs on the line (second kbd, mark, u, ins, small, abbr, sub, sup) stay rendered', async () => {
        await rendered(); await caretInKbd()
        const r = await win.evaluate(() => {
            const fx = [...document.querySelectorAll('.cm-content .cm-line')].find(l => /^Press /.test(l.innerText)), q = (s) => fx.querySelectorAll(s).length
            return { text: fx.innerText, faint: [...fx.querySelectorAll('.cm-faint-syntax')].map(e => e.textContent), kbd: [...fx.querySelectorAll('.cm-html-kbd')].map(e => e.textContent), hl: q('.cm-highlight'), u: q('.cm-html-u'), ins: q('.cm-html-ins'), small: q('.cm-html-small'), abbr: q('.cm-html-abbr'), sub: q('.cm-subscript'), sup: q('.cm-superscript') }
        })
        assert(r.text.includes('<kbd>Ctrl</kbd>'), 'raw <kbd>Ctrl</kbd> not shown: ' + JSON.stringify(r.text))
        assert(r.faint.includes('<kbd>') && r.faint.includes('</kbd>'), 'raw tags not cm-faint-syntax: ' + JSON.stringify(r.faint))
        for (const t of ['<mark>', '<u>', '<ins>', '<small>', '<abbr', '<sub>', '<sup>', 'onclick']) assert(!r.text.includes(t), `other pair ${t} went raw: ` + JSON.stringify(r.text))
        assert(r.kbd.includes('C'), 'second kbd not rendered: ' + JSON.stringify(r.kbd))
        eq([r.hl, r.u, r.ins, r.small, r.abbr, r.sub, r.sup], [1, 1, 1, 1, 1, 1, 1], 'rendered mark/u/ins/small/abbr/sub/sup counts')
        await caretFar()
        return 'faint: ' + JSON.stringify(r.faint)
    })
    await check('HT-4', 'htmltags', 'contrast of .cm-html-kbd text on its (composited) background >= 4.5:1 in light and dark', async () => {
        try {
            const out = []
            for (const theme of ['light', 'dark']) {
                await setTheme(theme)
                await waitFor(() => win.evaluate((t) => document.body.getAttribute('data-theme') === t, theme), { what: `body data-theme=${theme}` })
                await rendered(); await sleep(300)
                const p = await win.evaluate(() => {
                    const parse = (s) => { const m = s.match(/[\d.]+/g).map(Number); return { rgb: m.slice(0, 3), a: m.length > 3 ? m[3] : 1 } }
                    const over = (top, under) => top.rgb.map((c, i) => c * top.a + under[i] * (1 - top.a))
                    const k = [...document.querySelectorAll('.cm-content .cm-line')].find(l => /^Press /.test(l.innerText)).querySelector('.cm-html-kbd')
                    const chain = []; for (let e = k; e; e = e.parentElement) chain.push(parse(getComputedStyle(e).backgroundColor))
                    let under = [255, 255, 255]; for (const c of chain.slice(1).reverse()) under = over(c, under)
                    return { color: parse(getComputedStyle(k).color).rgb, bg: over(chain[0], under), rawBg: getComputedStyle(k).backgroundColor, rawColor: getComputedStyle(k).color }
                })
                const r = ratio(p.color, p.bg)
                out.push(`${theme} ${r.toFixed(2)} (text ${p.rawColor} on ${p.rawBg} = ${p.bg.map(Math.round)})`)
                if (r < 4.5) throw new Error(`${theme}: contrast ${r.toFixed(2)} < 4.5 (${out.join(', ')})`)
            }
            return out.join(', ')
        } finally { await setTheme('light').catch(() => {}) }
    })
    await check('HT-5', 'htmltags', 'File > Export to HTML: <kbd>, <mark>, <u>, <ins>, <small>, <abbr title="HyperText Markup Language">, <details> present; no style= / on...= / color:red from the source (the kbd with style and onclick comes out plain); no <script', async () => {
        await caretFar()
        const dst = join(Wh, 'ht-out.html'); await ui.stubSave(app, dst)
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to HTML', { exact: true }).click()
        await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 60000, what: 'Export to HTML file' })
        const h = readFileSync(dst, 'utf8'), b = h.slice(h.indexOf('<body')), flat = b.slice(0, 300).replace(/\s+/g, ' ')
        for (const s of ['<kbd>Ctrl</kbd>', '<kbd>C</kbd>', '<kbd>K</kbd>', '<mark>marked</mark>', '<u>under</u>', '<ins>added</ins>', '<small>small</small>', '<abbr title="HyperText Markup Language">HTML</abbr>', '<details>', '<summary>S</summary>', '<sub>2</sub>', '<sup>2</sup>']) assert(b.includes(s), 'export missing ' + s + ': ' + flat)
        assert(!/<[^>]*\sstyle\s*=/i.test(b), 'style= attribute in the exported body: ' + (b.match(/<[^>]*\sstyle\s*=[^>]*>/i) || [''])[0].slice(0, 200))
        assert(!/<[^>]*\son[a-z]+\s*=/i.test(b), 'on...= attribute in the exported body: ' + (b.match(/<[^>]*\son[a-z]+\s*=[^>]*>/i) || [''])[0].slice(0, 200))
        assert(!b.includes('color:red') && !b.includes('onclick') && !b.includes('x()'), 'source style/handler/script text leaked into the export')
        assert(!/<script/i.test(h), 'export contains <script')
    })
    await check('HT-6', 'htmltags', '<details> line stays raw source (no widget, no details/summary element in the editor); the table cell shows span.cm-html-kbd "K"; the Hebrew line stays RTL with kbd and mark rendered; no page errors through the scenario', async () => {
        await rendered()
        const r = await win.evaluate((DET) => {
            const lines = [...document.querySelectorAll('.cm-content .cm-line')], d = lines.find(l => l.innerText.includes('<details>')), h = lines.find(l => /שלום/.test(l.innerText)), cs = (e) => getComputedStyle(e)
            const td = document.querySelector('.cm-table-widget td span.cm-html-kbd')
            return {
                det: d && d.innerText, detHas: !!d && DET === d.textContent, detEls: document.querySelectorAll('.cm-content details, .cm-content summary').length, detSpans: d ? d.querySelectorAll('.cm-html-kbd, .cm-highlight, .cm-widgetBuffer, [class*=widget]').length : -1,
                cell: td?.textContent, cellTag: td?.closest('td')?.textContent,
                heb: h && { dir: cs(h).direction, rtl: h.matches(':dir(rtl)'), text: h.innerText, kbd: h.querySelector('.cm-html-kbd')?.textContent, mark: h.querySelector('.cm-highlight')?.textContent },
            }
        }, DET)
        assert(r.det !== null && r.detHas, 'details line is not the raw source: ' + JSON.stringify(r.det)); eq(r.detEls, 0, 'details/summary elements in the editor'); eq(r.detSpans, 0, 'rendered spans/widgets on the details line')
        eq(r.cell, 'K', 'table cell span.cm-html-kbd text'); eq(r.cellTag, 'K', 'table cell text (no raw tags)')
        assert(r.heb && (r.heb.dir === 'rtl' || r.heb.rtl), 'Hebrew line not rtl: ' + JSON.stringify(r.heb))
        eq(r.heb.kbd, 'מקש', 'Hebrew kbd'); eq(r.heb.mark, 'סימון', 'Hebrew mark'); assert(!r.heb.text.includes('<') && r.heb.text.indexOf('שלום') < r.heb.text.indexOf('עולם'), 'Hebrew line text: ' + JSON.stringify(r.heb.text))
        const pe = pageErrors.slice(errs0); assert(pe.length === 0, 'page errors: ' + JSON.stringify(pe.slice(0, 3)))
        return `Hebrew direction ${r.heb.dir}, details raw, cell kbd "${r.cell}"`
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('htmltags', e) } finally { await reap('htmltags') }

// ---------------------------------------------------------------- scenario: session restore, encryption, close handshake
if (want('session')) try {
    const Us = tmp('nf-s-u-'), Ws = tmp('nf-s-w-'); cleanup.push(Us, Ws)
    const A = join(Ws, 'alpha.md'); writeFileSync(A, 'alpha\n')
    const DOT = join(Ws, 'my..notes.md'); writeFileSync(DOT, 'dot base\n')
    const BIG = join(Ws, 'long.md'); writeFileSync(BIG, Array.from({ length: 400 }, (_, i) => `line ${i} lorem ipsum dolor sit amet`).join('\n') + '\n')
    const MARK = 'UNSAVEDBODY' + Math.random().toString(36).slice(2, 12).toUpperCase()
    const TITLE = 'TITLELINE' + Math.random().toString(36).slice(2, 10).toUpperCase()
    const CONTROL = 'CONTROLPLAINTEXT' + Math.random().toString(36).slice(2, 14).toUpperCase()
    let r = await L(Us); let { app, win } = r
    await ui.openViaDialog(app, win, A); await waitFor(async () => (await ui.activeTitle(win)) === 'alpha.md', { what: 'alpha open' })
    await ui.openViaDialog(app, win, DOT); await waitFor(async () => (await ui.activeTitle(win)) === 'my..notes.md', { what: 'dot open' }); await sleep(400); await ui.typeAtEnd(win, 'DOT-EDIT')
    await win.locator('[class*=tabsList] > div', { hasText: 'alpha.md' }).click(); await sleep(400); await ui.typeAtEnd(win, 'EDIT-A')
    await win.keyboard.press('Control+n'); await sleep(300); await ui.typeAtEnd(win, TITLE); await win.keyboard.press('Enter'); await win.keyboard.type(MARK)
    await ui.openViaDialog(app, win, BIG); await waitFor(async () => (await ui.activeTitle(win)) === 'long.md', { what: 'long open' })
    await win.evaluate((c) => new Promise((res, rej) => { const q = indexedDB.open('e2e-control', 1); q.onupgradeneeded = () => q.result.createObjectStore('s'); q.onsuccess = () => { const t = q.result.transaction('s', 'readwrite'); t.objectStore('s').put(c, 'k'); t.oncomplete = () => res(); t.onerror = () => rej(t.error) } }), CONTROL)
    await sleep(1500)
    await win.screenshot({ path: join(shots, `win-session-before-close.jpg`) }).catch(() => {})
    const procCount = () => execFileSync('tasklist', ['/fi', 'imagename eq Notepad Flux.exe', '/fo', 'csv', '/nh']).toString().split('\n').filter(l => /Notepad Flux\.exe/.test(l)).length
    const pids = new Array(procCount())
    let closeRes
    await check('CLOSE-1', 'close', 'closing the window (X path) with dirty tabs is not blocked; exits via the flush handshake, no timeout fallback', async () => {
        closeRes = await ui.closeViaX(app)
        assert(closeRes.exited, 'process still running 10s after close (dirty tab blocked closing)')
        const t = logOf(Us); assert(/\bquit\b/.test(t), 'no quit line'); assert(!t.includes('did not confirm session flush'), 'handshake timed out')
        assert(closeRes.ms < 3000, 'close took ' + closeRes.ms + 'ms')
        await sleep(3000)
        const alive = procCount(); assert(alive === 0, 'leftover Notepad Flux.exe processes 3s after quit (D8): ' + alive)
        return closeRes.ms + 'ms; ' + pids.length + ' processes, none left'
    }, { smoke: true })
    await app.close().catch(() => {})
    await check('ENC-1', 'encryption', 'session text is not readable as plaintext anywhere under userData (IndexedDB etc.); control: an unencrypted marker IS findable', async () => {
        const files = walk(Us).filter(f => !/[\\/]logs[\\/]/.test(f))
        const find = (needle) => files.filter(f => { try { const b = readFileSync(f); return b.includes(Buffer.from(needle, 'utf8')) || b.includes(Buffer.from(needle, 'utf16le')) } catch { return false } })
        const leaks = [...find(MARK), ...find('EDIT-A'), ...find('lorem ipsum dolor')]  // bodies only; titles are ENC-2
        const ctl = find(CONTROL)
        assert(ctl.length > 0, 'INCONCLUSIVE: control marker not found in any file, so a plaintext search proves nothing')
        assert(leaks.length === 0, 'plaintext session content found in: ' + leaks.map(f => f.replace(Us, '<ud>')).join(', '))
        assert(files.some(f => /IndexedDB/.test(f)), 'no IndexedDB files at all')
        return 'control found in ' + ctl.length + ' file(s), session body text in 0'
    }, { smoke: true })
    await check('ENC-2', 'encryption', 'first line of an unsaved note (tab title) and file paths / names of open files are not stored as plaintext', async () => {
        const files = walk(Us).filter(f => !/\/logs\//.test(f) && /IndexedDB|Local Storage/.test(f))
        const hits = files.filter(f => { try { const b = readFileSync(f); return b.includes(Buffer.from(TITLE, 'utf8')) || b.includes(Buffer.from(Ws, 'utf8')) || b.includes(Buffer.from('alpha.md', 'utf8')) } catch { return false } })
        assert(hits.length === 0, 'first line of the unsaved note "' + TITLE + '" (stored as tab title) is plaintext in: ' + hits.map(f => f.replace(Us, '<ud>')).join(', '))
    })

    r = await L(Us); ({ app, win } = r)
    await sleep(1500)
    await check('SES-1', 'session', 'relaunch restores tabs, unsaved text, dirty marks and the active tab; no decrypt / allowlist errors in the log', async () => {
        const tabs = await ui.tabsInfo(win)
        for (const n of ['alpha.md', 'long.md']) assert(tabs.some(t => t.title === n), 'tab missing: ' + n + ' have ' + JSON.stringify(tabs.map(t => t.title)))
        assert(tabs.find(t => t.title === 'alpha.md').dirty, 'alpha.md lost dirty mark')
        eq(tabs.find(t => t.active).title, 'long.md', 'active tab')
        let found = false
        for (let i = 0; i < tabs.length; i++) { await win.locator('[class*=tabsList] > div').nth(i).click(); await sleep(250); if ((await ui.editorText(win)).includes(MARK)) found = true }
        assert(found, 'unsaved new-tab text not restored')
        const t = logOf(Us); assert(!/Failed to decrypt/i.test(t), 'decrypt failure in log'); assert(!/read: denied/.test(t), 'denied read in log')
    }, { smoke: true })
    await check('SES-2', 'session', 'restored file tab is still saveable in place without re-picking (QA 13): no dialog, no "not authorized", bytes on disk', async () => {
        await ui.stubSave(app, join(Ws, 'MUST-NOT.md'))
        await win.locator('[class*=tabsList] > div', { hasText: 'alpha.md' }).click(); await sleep(400)
        assert((await ui.editorText(win)).includes('EDIT-A'), 'restored text missing')
        await ui.toastClear(win); await win.keyboard.press('Control+s')
        await waitFor(() => readFileSync(A, 'utf8') === 'alpha\nEDIT-A', { what: 'in-place save of restored tab' })
        eq(await ui.saveCalls(app), 0, 'save dialog shown'); assert(!/not authorized/i.test(await ui.toastText(win)), 'authorization toast')
    }, { smoke: true })
    await check('DOTDOT-2', 'grants', 'a restored tab for a file name containing ".." (my..notes.md) is saveable in place after relaunch (grant persisted and re-read)', async () => {
        await ui.stubSave(app, join(Ws, 'MUST-NOT2.md'))
        await win.locator('[class*=tabsList] > div', { hasText: 'my..notes.md' }).click(); await sleep(400)
        assert((await ui.editorText(win)).includes('DOT-EDIT'), 'restored text missing'); assert(!(await ui.tabsInfo(win)).find(t => t.title === 'my..notes.md').missing, 'marked missing')
        await win.keyboard.press('Control+s')
        await waitFor(() => readFileSync(DOT, 'utf8') === 'dot base\nDOT-EDIT', { what: 'in-place save of my..notes.md' }); eq(await ui.saveCalls(app), 0)
    })
    const MV = join(Ws, 'moved-me.md'), GONE = join(Ws, 'gone-soon.md'); writeFileSync(MV, 'moved body\n'); writeFileSync(GONE, 'gone body\n')
    await ui.openViaDialog(app, win, MV); await waitFor(async () => (await ui.activeTitle(win)) === 'moved-me.md', { what: 'mv open' }); await sleep(400)
    await ui.openViaDialog(app, win, GONE); await waitFor(async () => (await ui.activeTitle(win)) === 'gone-soon.md', { what: 'gone open' }); await sleep(1200)
    await ui.closeViaX(app); await app.close().catch(() => {})
    const MOVED = join(Ws, 'moved-away.md'); renameSync(MV, MOVED); rmSync(GONE)
    r = await L(Us); ({ app, win } = r); await sleep(2000)
    await check('SES-3', 'session', 'restored tab whose file was moved/deleted shows the warning mark (tab text kept); log has file-exists: missing', async () => {
        const tabs = await ui.tabsInfo(win)
        for (const n of ['moved-me.md', 'gone-soon.md']) assert(tabs.find(t => t.title === n)?.missing, n + ' not marked missing: ' + JSON.stringify(tabs))
        assert(!tabs.find(t => t.title === 'alpha.md').missing, 'untouched file wrongly marked')
        assert(/file-exists: missing .*moved-me\.md/.test(logOf(Us)), 'no log line')
        await win.locator('[class*=tabsList] > div', { hasText: 'moved-me.md' }).click(); await sleep(300)
        assert((await ui.editorText(win)).includes('moved body'), 'text of missing-file tab lost')
        await win.screenshot({ path: join(shots, `win-missing-file-tab.jpg`) }).catch(() => {})
    })
    await check('SES-4', 'session', 'Ctrl+S on a missing-file tab routes to Save As (new location), writes there, clears the mark', async () => {
        const dst = join(Ws, 'relocated.md'); await ui.stubSave(app, dst)
        await win.keyboard.press('Control+s')
        await waitFor(() => existsSync(dst), { what: 'Save As target' })
        eq(await ui.saveCalls(app), 1, 'Save As dialog count'); assert(!existsSync(join(Ws, 'moved-me.md')), 'file recreated at the old path')
        eq(readFileSync(dst, 'utf8'), 'moved body\n')
        await waitFor(async () => !(await ui.tabsInfo(win)).find(t => t.title === 'relocated.md')?.missing, { what: 'mark cleared' })
    })
    await check('SES-5', 'recent', 'after a relaunch, a file opened in the previous run opens from File > Recent directly: no picker, no error, no denied read (D6)', async () => {
        await ui.toastClear(win)
        await app.evaluate(({ dialog }) => { globalThis.__picker = 0; dialog.showOpenDialog = async () => { globalThis.__picker++; return { canceled: true, filePaths: [] } } })
        const before = await ui.tabsInfo(win); const n0 = before.filter(t => t.title === 'alpha.md').length
        assert(n0 === 1, 'precondition: alpha.md restored exactly once, got ' + n0 + ' in ' + before.map(t => t.title).join(','))
        await win.locator('[class*=tabsList] > div', { hasText: 'my..notes.md' }).click(); await sleep(300)  // make another tab active
        await ui.openRecent(win, 'alpha.md')
        // v1.4.1 dedupe: alpha.md is already open, so Recent focuses it and adds no copy
        await waitFor(async () => (await ui.activeTitle(win)) === 'alpha.md', { what: 'alpha.md focused from Recent' })
        eq((await ui.tabsInfo(win)).length, before.length, 'tab count changed: Recent opened a duplicate'); eq((await ui.tabsInfo(win)).filter(t => t.title === 'alpha.md').length, 1, 'alpha.md copies')
        eq(await app.evaluate(() => globalThis.__picker), 0, 'picker opened'); assert(!/read: denied/.test(logOf(Us)), 'denied read in log'); assert((await ui.toastText(win)).trim() === '', 'toast: ' + await ui.toastText(win))
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('session', e) } finally { await reap('session') }

// ---------------------------------------------------------------- scenario: close races
if (want('close')) try {
    for (const via of ['x', 'menu-exit', 'menu-close-window']) {
        const Uc = tmp('nf-c-u-'), Wc = tmp('nf-c-w-'); cleanup.push(Uc, Wc)
        const F = join(Wc, 'dirty.md'); writeFileSync(F, 'base\n')
        const MARK = 'RACE' + via.replace(/\W/g, '') + Math.random().toString(36).slice(2, 8).toUpperCase()
        let { app, win } = await L(Uc)
        await ui.openViaDialog(app, win, F); await waitFor(async () => (await ui.activeTitle(win)) === 'dirty.md', { what: 'open' }); await sleep(400)
        await ui.typeAtEnd(win, MARK)
        // no wait: close immediately after the last keystroke
        let res
        if (via === 'x') res = await ui.closeViaX(app)
        else {
            const proc = app.process(); const exited = new Promise(r => proc.once('exit', r)); const t0 = Date.now()
            await win.getByText('File', { exact: true }).first().click()
            await win.getByText(via === 'menu-exit' ? 'Exit' : 'Close Window', { exact: true }).click()
            await Promise.race([exited, sleep(10000)]); res = { exited: proc.exitCode !== null || proc.signalCode !== null, ms: Date.now() - t0 }
        }
        await check('CLOSE-' + via, 'close', `type then close immediately (${via}) with a dirty file tab: window closes without a prompt, text survives relaunch`, async () => {
            assert(res.exited, 'app did not exit within 10s (dirty tab blocked closing, or a prompt)')
            assert(!logOf(Uc).includes('did not confirm session flush'), 'handshake timed out (fell back to 3s)')
            await app.close().catch(() => {})
            const r2 = await L(Uc); await sleep(1500)
            const tabs = await ui.tabsInfo(r2.win); const d = tabs.find(t => t.title === 'dirty.md'); assert(d, 'tab missing after relaunch'); assert(d.dirty, 'dirty mark lost')
            await r2.win.locator('[class*=tabsList] > div', { hasText: 'dirty.md' }).click(); await sleep(300)
            assert((await ui.editorText(r2.win)).includes(MARK), 'typed text lost: ' + JSON.stringify((await ui.editorText(r2.win)).slice(0, 80)))
            assert(readFileSync(F, 'utf8') === 'base\n', 'unsaved text leaked to disk')
            await r2.app.close().catch(() => {})
            return res.ms + 'ms'
        }, { smoke: via === 'x' })
        await app.close().catch(() => {})
    }
} catch (e) { await scenarioCrashed('close', e) } finally { await reap('close') }

// ---------------------------------------------------------------- scenario: opening files right after launch
if (want('race')) try {
    const Ur = tmp('nf-r-u-'), Wr = tmp('nf-r-w-'); cleanup.push(Ur, Wr)
    const f1 = join(Wr, 'first-doc.md'), f2 = join(Wr, 'second-doc.md'); writeFileSync(f1, 'FIRST-DOC-BODY\n'); writeFileSync(f2, 'SECOND-DOC-BODY\n')
    const { app, win } = await L(Ur, { settle: 0 })
    await check('RACE-1', 'session', 'two files opened in quick succession right after launch get distinct tabs; the editor shows the active file and typing never lands in another file', async () => {
        await ui.openViaDialog(app, win, f1); await sleep(1500)
        await ui.openViaDialog(app, win, f2); await sleep(1500)
        const tabs = await ui.tabsInfo(win)
        eq(tabs.filter(t => t.active).length, 1, 'tabs flagged active: ' + JSON.stringify(tabs.map(t => t.title + (t.active ? '*' : ''))))
        const t = await ui.editorText(win)
        assert(t.includes('SECOND-DOC-BODY') && !t.includes('FIRST-DOC-BODY'), 'editor shows the wrong document: ' + JSON.stringify(t.slice(0, 40)))
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('race', e) } finally { await reap('race') }

// ---------------------------------------------------------------- scenario: race with a NON-EMPTY saved session
if (want('race2')) try {
    const Ub = tmp('nf-r2-base-'), Wr = tmp('nf-r2-w-'); cleanup.push(Ub, Wr)
    const F = join(Wr, 'early.md'); writeFileSync(F, 'EARLY-FILE-BODY\n')
    { // build a profile that already has saved tabs
        const { app, win } = await L(Ub)
        await ui.typeAtEnd(win, 'SAVED-ONE')
        for (const n of ['TWO', 'THREE']) { await win.keyboard.press('Control+n'); await sleep(300); await ui.typeAtEnd(win, 'SAVED-' + n) }
        await sleep(1500); await ui.closeViaX(app); await app.close().catch(() => {})
    }
    const outcomes = []
    for (let i = 0; i < 3; i++) {
        const Ua = tmp('nf-r2-a-'); cleanup.push(Ua); cpSync(Ub, Ua, { recursive: true })
        const { app, win } = await L(Ua, { settle: 0 })
        await ui.openViaDialog(app, win, F)
        await sleep(5000)
        const tabs = await ui.tabsInfo(win); const text = await ui.editorText(win)
        outcomes.push({ titles: tabs.map(t => t.title), active: tabs.filter(t => t.active).map(t => t.title), early: tabs.some(t => t.title === 'early.md'), editorHasEarly: text.includes('EARLY-FILE-BODY'), restored: tabs.length })
        if (i === 0) await win.screenshot({ path: join(shots, `win-race-nonempty-profile.jpg`) }).catch(() => {})
        await app.close().catch(() => {})
    }
    await check('RACE-2', 'session', 'profile with saved tabs: a file opened right after launch (before the session load finishes) survives, tabs are restored, exactly one tab is active and the editor shows the file', async () => {
        const bad = outcomes.filter(o => !(o.early && o.restored >= 4 && o.active.length === 1 && o.editorHasEarly))
        const summary = outcomes.map((o, i) => `#${i + 1}: tabs=[${o.titles.join(' | ')}] active=[${o.active.join(',')}] earlyTabKept=${o.early} editorShowsEarlyFile=${o.editorHasEarly}`).join(' ;; ')
        assert(bad.length === 0, `${bad.length}/3 attempts wrong. ` + summary)
        return summary
    })
    // Typing straight through the moment the session load completes, with an early tab whose id collides with a saved one.
    // 'slow' = deterministic: from the test side, the main-process safe-storage decrypt handler is wrapped to take 0.6 s per call and the page is reloaded,
    // so the session load (which must decrypt the stored key first) finishes in the middle of the typing on every platform.
    // No application hook is used: only ipcMain.removeHandler/handle through Playwright's app.evaluate.
    const reps = Number((argv.find(a => a.startsWith('--race3=')) || '--race3=1').slice(8)) || 1
    for (const slow of [false, true]) for (let rep = 1; rep <= reps; rep++) {
        const Ua = tmp('nf-r3-a-'); cleanup.push(Ua); cpSync(Ub, Ua, { recursive: true })
        const { app, win } = await L(Ua, { settle: 0 })
        if (slow) {
            await app.evaluate(({ ipcMain, safeStorage }) => {
                ipcMain.removeHandler('safe-storage-decrypt')
                ipcMain.handle('safe-storage-decrypt', async (e, b64) => { await new Promise(r => setTimeout(r, 600)); return (await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'))).result })
            })
            await win.reload({ waitUntil: 'domcontentloaded' })
        }
        const tRef = Date.now(); let loadDoneMs = null
        const watcher = (async () => { while (loadDoneMs === null && Date.now() - tRef < 20000) { try { if ((await ui.tabsInfo(win)).length >= 4) loadDoneMs = Date.now() - tRef } catch { /* page busy */ } await sleep(50) } })()
        if (slow) await app.evaluate(() => { delete globalThis.__openArgs })
        await ui.openViaDialog(app, win, F)
        // After a reload, DOMContentLoaded precedes App's window keydown listener (a useEffect), so the first Ctrl+O can be dropped.
        // Deterministic signal: main's dialog stub records __openArgs only when the shortcut was handled; re-press until it is (bounded).
        if (slow) {
            for (let n = 0; n < 40 && !(await app.evaluate(() => globalThis.__openArgs)); n++) { await win.keyboard.press('Control+o'); await sleep(150) }
            assert(await app.evaluate(() => globalThis.__openArgs), 'Ctrl+O never reached the open dialog after reload (app never took shortcuts)')
        }
        const typed = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ'
        let typeErr = null
        const typeStart = Date.now() - tRef; let typeEnd = null
        try { await win.locator('.cm-content').click({ timeout: 8000 }); await win.keyboard.press('Control+End'); await win.keyboard.type(typed, { delay: 60 }); typeEnd = Date.now() - tRef } catch (e) { typeErr = String(e.message).split('\n')[0] }
        await sleep(3000); await watcher
        const tabs = await ui.tabsInfo(win); const seen = {}
        for (let i = 0; i < tabs.length; i++) { await win.locator('[class*=tabsList] > div').nth(i).click(); await sleep(300); seen[tabs[i].title] = (await ui.editorText(win)).replace(/\n+$/, '') }
        const rec = { titles: tabs.map(t => t.title), seen, typeErr, timing: { typeStartMs: typeStart, typeEndMs: typeEnd, loadDoneMs } }
        // relaunch the same profile: every tab exactly once, restored tabs intact, early tab intact (no orphan rows, no stray text)
        await ui.closeViaX(app); await app.close().catch(() => {})
        const rl = await L(Ua); const after = {}; const nAfter = (await ui.tabsInfo(rl.win)).length
        for (let i = 0; i < nAfter; i++) { await rl.win.locator('[class*=tabsList] > div').nth(i).click(); await sleep(300); const t = (await ui.tabsInfo(rl.win))[i].title; after[t] = [...(after[t] || []), (await ui.editorText(rl.win)).replace(/\n+$/, '')] }
        await rl.app.close().catch(() => {})
        rec.relaunch = after
        await check((slow ? 'RACE-3s' : 'RACE-3') + (reps > 1 ? '.' + rep : ''), 'session', (slow ? '[load slowed from the test side] ' : '') + 'typing into an early tab straight through the end of the session load: every key lands in that tab, in order; no restored tab gets stray characters', async () => {
            assert(!typeErr, 'could not type: ' + typeErr)
            if (slow) assert(loadDoneMs !== null && loadDoneMs > typeStart && loadDoneMs < typeEnd, 'precondition not met: the session load did not finish in the middle of the typing ' + JSON.stringify(rec.timing))
            const early = Object.entries(seen).find(([t]) => t === 'early.md')?.[1]
            assert(early !== undefined, 'early tab missing: ' + JSON.stringify(rec))
            assert(early.includes(typed), `early tab text ${JSON.stringify(early)} lacks the typed run ${typed}`)
            for (const n of ['SAVED-ONE', 'SAVED-TWO', 'SAVED-THREE']) assert(seen[n] === n, `restored tab ${n} changed: ${JSON.stringify(seen[n])}; all tabs: ${JSON.stringify(rec)}`)
            const dup = Object.entries(rec.relaunch).filter(([, v]) => v.length !== 1).map(([k]) => k)
            assert(dup.length === 0, 'after relaunch these tabs are missing or duplicated: ' + dup.join(', ') + ' ' + JSON.stringify(rec.relaunch))
            for (const n of ['SAVED-ONE', 'SAVED-TWO', 'SAVED-THREE']) assert(rec.relaunch[n]?.[0] === n, `restored tab ${n} after relaunch: ${JSON.stringify(rec.relaunch[n])}`)
            assert(rec.relaunch['early.md']?.[0]?.startsWith('EARLY-FILE-BODY') && rec.relaunch['early.md'][0].includes(typed), 'early tab after relaunch: ' + JSON.stringify(rec.relaunch['early.md']))
            eq(Object.keys(rec.relaunch).length, 4, 'tab count after relaunch: ' + Object.keys(rec.relaunch).join(','))
            return JSON.stringify(rec)
        })
        await app.close().catch(() => {})
    }
} catch (e) { await scenarioCrashed('race2', e) } finally { await reap('race2') }

// ---------------------------------------------------------------- scenarios: several windows, hand-over, File > Exit (3dfc5e8, afd0354)
const scenarioCtx = () => ({ smoke: flag('smoke'), L, check, na, ui, sleep, waitFor, assert, eq, logOf, tmp, cleanup, join, existsSync, readdirSync, readFileSync, isWin: true })
if (want('failover') || want('multiwin')) try { await multiWindow(scenarioCtx()) } catch (e) { await scenarioCrashed('multiwin', e) } finally { await reap('multiwin') }
if (want('failover') || want('orphan')) try { await orphanRows(scenarioCtx()) } catch (e) { await scenarioCrashed('orphan', e) } finally { await reap('orphan') }
if (want('override')) try { await overrideScenarios(scenarioCtx()) } catch (e) { await scenarioCrashed('override', e) } finally { await reap('override') }

// ---------------------------------------------------------------- scenario: second window
if (want('newwin')) try {
    const Un = tmp('nf-n-u-'); cleanup.push(Un)
    const { app, win } = await L(Un)
    await check('TAB-2', 'tabs', 'tabs keep a fixed width (3 tabs ~160px each); "+" sits at the right edge of the caption-button-free area (Windows)', async () => {
        await win.keyboard.press('Control+n'); await win.keyboard.press('Control+n'); await sleep(400)
        const r = await win.evaluate(() => { const l = document.querySelector('[class*=tabsList]'); const ts = [...l.children].map(t => Math.round(t.getBoundingClientRect().width)); const b = document.querySelector('[title^="New Tab"]').getBoundingClientRect(); const c = document.querySelector('[class*=tabsContainer]').getBoundingClientRect(); return { ts, bRight: b.right, cRight: c.right, lastRight: l.lastElementChild.getBoundingClientRect().right, bLeft: b.left } })
        assert(r.ts.length === 3 && r.ts.every(w => w >= 150 && w <= 170), 'tab widths ' + r.ts)
        const wr = await win.evaluate(() => navigator.windowControlsOverlay.getTitlebarAreaRect().right); assert(wr - r.bRight < 24 && r.bRight <= wr, `"+" is not at the right edge of the caption-free area: right ${r.bRight} vs overlay free area ${wr}`)
    })
    await ui.typeAtEnd(win, 'FIRST-WINDOW-TEXT')
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await check('WIN-3', 'window', 'dark theme: a new window gets the dark backgroundColor (#1E1E1E) and the preload bridge', async () => {
        const wp = app.waitForEvent('window', { timeout: 15000 })
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('New Window', { exact: true }).click()
        const w2 = await wp; await w2.waitForLoadState('domcontentloaded')
        assert(await w2.evaluate(() => !!window.electronAPI), 'second window has no bridge')
        const own = (await ui.mainWindows(app)).filter(w => /app\.asar\/dist\/index\.html/.test(w.url)); assert(own.length === 2, 'New Window did not open a second app window: ' + JSON.stringify(own.map(w => w.url)))
        const bgs = await ui.mainWindows(app); assert(bgs.filter(w => /index\.html/.test(w.url)).some(w => w.bg.toUpperCase() === '#1E1E1E'), 'bg: ' + JSON.stringify(bgs.map(w => w.bg)))
        await w2.screenshot({ path: join(shots, `win-dark-second-window.jpg`) }).catch(() => {})
    })
    await check('WIN-4', 'window', 'second window with unsaved text: X asks Keep editing/Discard; Keep keeps it, Discard closes only that window; first window untouched', async () => {
        const w2 = app.windows().filter(w => /index\.html/.test(w.url())).find(w => w !== win); assert(w2, 'second window missing')
        await w2.locator('.cm-content').click(); await w2.keyboard.type('SECOND-WINDOW-TEXT'); await sleep(500)
        await app.evaluate(({ dialog }) => { globalThis.__box = []; globalThis.__choice = 1; dialog.showMessageBoxSync = (...a) => { globalThis.__box.push(1); return globalThis.__choice } })
        const close2 = () => app.evaluate(({ BrowserWindow }) => { const ws = BrowserWindow.getAllWindows().filter(w => /index\.html/.test(w.webContents.getURL())).sort((a, b) => a.id - b.id); ws[ws.length - 1].close() })
        await close2(); await sleep(2500)
        eq(await app.evaluate(() => globalThis.__box.length), 1, 'prompt count after first close'); eq((await ui.mainWindows(app)).filter(w => /index\.html/.test(w.url)).length, 2, 'window closed despite Keep editing')
        await app.evaluate(() => { globalThis.__choice = 0 }); await close2(); await sleep(2500)
        eq((await ui.mainWindows(app)).filter(w => /index\.html/.test(w.url)).length, 1, 'Discard did not close the window')
        assert((await ui.editorText(win)).includes('FIRST-WINDOW-TEXT'), 'first window text changed')
        return 'prompt (dialog.showMessageBoxSync) stubbed: the real dialog is native and was not clicked'
    })
    await check('WIN-6', 'window', 'legitimate paths through the app-page rule: reload (page.reload(); F5 is Insert-date-time in this app) and navigation to the own page with a query are not blocked; bridge survives', async () => {
        await win.evaluate(() => { window.__marker = 1 }); await win.reload({ waitUntil: 'domcontentloaded' })
        assert(await win.evaluate(() => window.__marker === undefined && !!window.electronAPI), 'reload() did not reload / lost bridge')
        win.evaluate(() => { location.href = location.href.split('#')[0].split('?')[0] + '?q=1' }).catch(() => {})
        await waitFor(async () => { try { return /\?q=1/.test(win.url()) && (await win.evaluate(() => !!window.electronAPI)) } catch { return false } }, { what: 'own-page navigation with query' })
        assert(!/Blocked (window\.open|open-external|unsafe)/.test(logOf(Un)), 'a block was logged: ' + (logOf(Un).match(/.*Blocked (window\.open|open-external|unsafe).*/) || [])[0])
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('newwin', e) } finally { await reap('newwin') }

// ---------------------------------------------------------------- scenario: single instance (A4)
if (want('single')) try {
    const Ui = tmp('nf-i-u-'), Xi = tmp('nf-i-x-'); cleanup.push(Ui, Xi)
    const { app } = await L(Ui, { env: { XDG_CONFIG_HOME: Xi } })
    await check('SINGLE-1', 'launch', 'launching a second instance focuses the existing window: second process exits, no second window, no second start block (A4)', async () => {
        const { spawn } = await import('node:child_process')
        const args = noSandbox ? ['--no-sandbox'] : []
        const p = spawn(binary, args, { env: { ...process.env, ...env, XDG_CONFIG_HOME: Xi, NOTEPAD_FLUX_USER_DATA: Ui }, stdio: 'ignore' })
        const code = await new Promise(r => { p.once('exit', r); setTimeout(() => { p.kill('SIGKILL'); r('timeout') }, 15000) })
        assert(code !== 'timeout', 'second instance stayed running (no single-instance lock)')
        eq((await ui.mainWindows(app)).filter(w => /index\.html/.test(w.url)).length, 1, 'window count')
        eq((logOf(Ui).match(/start \{/g) || []).length, 1, 'start blocks in log')
        return 'second instance exit code ' + code
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('single', e) } finally { await reap('single') }


// ---------------------------------------------------------------- Windows-only: default userData location (one launch against the default profile)
if (want('datadir')) try {
    const dflt = join(process.env.USERPROFILE, 'AppData', 'LocalLow', 'Notepad Flux')
    const existed = existsSync(dflt)
    const { app } = await L(null)
    await check('WIN-DATA-1', 'window', 'without NOTEPAD_FLUX_USER_DATA the profile lives in %USERPROFILE%\\AppData\\LocalLow\\Notepad Flux (session log and grants land there)', async () => {
        assert(!existed, 'default profile dir existed before this run (cannot separate old from new): ' + dflt)
        const ud = await app.evaluate(({ app }) => app.getPath('userData'))
        eq(ud, dflt, 'app.getPath(userData)'); await sleep(1500)
        assert(existsSync(join(dflt, 'logs', 'main.log')), 'no logs\\main.log in the default profile')
        assert(/userData: '.*LocalLow.*Notepad Flux'/.test(readFileSync(join(dflt, 'logs', 'main.log'), 'utf8').replace(/\\\\\\\\/g, '\\\\')), 'start block userData')
        return ud
    })
    await ui.closeViaX(app); await app.close().catch(() => {})
    if (!existed) rmSync(dflt, { recursive: true, force: true })      // clean up: this dir was created by this run
} catch (e) { await scenarioCrashed('datadir', e) } finally { await reap('datadir') }

// ---------------------------------------------------------------- Windows-only: caption buttons driven with real mouse input
if (want('caption')) try {
    const Uc = tmp('nf-cap-u-'); cleanup.push(Uc)
    const { app, win } = await L(Uc)
    const ps = (script) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' })
    const click = (x, y) => ps(`Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] public static extern void mouse_event(int f,int dx,int dy,int d,int e);'; [W.U]::SetCursorPos(${x},${y}); Start-Sleep -Milliseconds 250; [W.U]::mouse_event(2,0,0,0,0); [W.U]::mouse_event(4,0,0,0,0)`)
    const shotDesktop = (name) => ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=New-Object Drawing.Bitmap([Windows.Forms.SystemInformation]::VirtualScreen.Width,[Windows.Forms.SystemInformation]::VirtualScreen.Height); $g=[Drawing.Graphics]::FromImage($b); $g.CopyFromScreen(0,0,0,0,$b.Size); $b.Save('${join(shots, name).replace(/\\/g, '\\\\')}',[Drawing.Imaging.ImageFormat]::Jpeg)`)
    const geo = () => app.evaluate(({ BrowserWindow, screen }) => { const w = BrowserWindow.getAllWindows().find(w => /index\.html/.test(w.webContents.getURL())); return { b: w.getBounds(), sf: screen.getPrimaryDisplay().scaleFactor, max: w.isMaximized(), min: w.isMinimized(), vis: w.isVisible() } })
    const state = async () => { const g = await geo(); return `${g.min ? 'minimized' : g.max ? 'maximized' : 'normal'}` }
    const area = await win.evaluate(() => navigator.windowControlsOverlay.getTitlebarAreaRect().width)
    const g0 = await geo(); const right = g0.b.x + g0.b.width, y = g0.b.y + 20, bw = Math.round((g0.b.width - area) / 3)
    const at = (i) => [Math.round(right - bw * (3 - i) + bw / 2), y]          // i = 0 minimise, 1 maximise, 2 close
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => /index\.html/.test(w.webContents.getURL())).focus()); await sleep(500)
    await check('WIN-7', 'window', 'caption buttons respond to real mouse clicks: maximise, restore, minimise, then close ends the app through the flush handshake', async () => {
        const trail = [`start=${await state()}`]; shotDesktop('win-desktop-normal.jpg')
        click(...at(1)); await sleep(1200); const afterMax = await state(); trail.push('max-click=' + afterMax)
        await win.screenshot({ path: join(shots, 'win-maximized.jpg') }).catch(() => {})
        shotDesktop('win-desktop-maximized.jpg')
        assert(afterMax === 'maximized', 'maximise click -> ' + afterMax + ' (button position guess x,y=' + at(1) + ', window ' + JSON.stringify(g0.b) + ')')
        const g1 = await geo(); const right1 = g1.b.x + g1.b.width; const at1 = (i) => [Math.round(right1 - bw * (3 - i) + bw / 2), g1.b.y + 20]
        click(...at1(1)); await sleep(1200); const afterRestore = await state(); trail.push('restore-click=' + afterRestore); assert(afterRestore === 'normal', 'restore click -> ' + afterRestore)
        click(...at(0)); await sleep(1200); const afterMin = await state(); trail.push('min-click=' + afterMin); assert(afterMin === 'minimized', 'minimise click -> ' + afterMin)
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => /index\.html/.test(w.webContents.getURL())).restore()); await sleep(800)
        const proc = app.process(); const exited = new Promise(r => proc.once('exit', r)); const t0 = Date.now()
        click(...at(2)); await Promise.race([exited, sleep(10000)])
        assert(proc.exitCode !== null, 'close button did not end the app within 10s'); trail.push('close-click exit in ' + (Date.now() - t0) + 'ms')
        assert(!logOf(Uc).includes('did not confirm session flush'), 'flush handshake timed out')
        return trail.join('; ')
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('caption', e) } finally { await reap('caption') }

// ---------------------------------------------------------------- scenario: profile written by the previous (Electron 40, sync safeStorage) build
if (want('legacykey')) try {
// The secure key blob written through the old sync safeStorage API must stay readable by this build's async API.
// Needs an older packaged build: NF_LEGACY_BIN=<path to the 1.4.4 Notepad Flux.exe>. Skipped loudly otherwise.
const legacyBin = process.env.NF_LEGACY_BIN || ''
if (!legacyBin || !existsSync(legacyBin)) na('KEY-LEGACY-1', 'encryption', 'secure key written by the Electron 40 (sync safeStorage) build still loads saved tabs on this build', 'SKIPPED: no older build found; set NF_LEGACY_BIN to a pre-async-safeStorage packaged binary (e.g. the Notepad Flux.exe from an installed 1.4.4; install it with setup.exe /S /D=C:\\nf\\legacy)')
else await check('KEY-LEGACY-1', 'encryption', 'secure key written by the Electron 40 (sync safeStorage) build still loads saved tabs on this build', async () => {
    const Uo = tmp('nf-legacy-'); cleanup.push(Uo)
    const MARK = 'LEGACY-' + Date.now()
    let oldKey
    { // old build creates the profile
        const { app, win } = await launch({ binary: legacyBin, userData: Uo, extraArgs: noSandbox ? ['--no-sandbox'] : [], env })
        try {
            await sleep(2500)
            assert(await win.evaluate(async () => (await window.electronAPI.safeStorage.isAvailable())), 'legacy build: safeStorage unavailable (keyring)')
            await ui.typeAtEnd(win, MARK + '-ONE')
            await win.keyboard.press('Control+n'); await sleep(300); await ui.typeAtEnd(win, MARK + '-TWO')
            await sleep(1500)
            oldKey = await win.evaluate(() => localStorage.getItem('notepad-flux-secure-key'))
            assert(oldKey, 'precondition: legacy build wrote no secure key copy, test would be vacuous')
            await ui.closeViaX(app)
        } finally { await app.close().catch(() => {}) }
    }
    const { app, win } = await L(Uo)
    try {
        await waitFor(async () => (await ui.tabsInfo(win)).length >= 2, { what: 'two restored tabs' })
        const tabs = await ui.tabsInfo(win); const seen = []
        for (let i = 0; i < tabs.length; i++) { await win.locator('[class*=tabsList] > div').nth(i).click(); await sleep(300); seen.push(await ui.editorText(win)) }
        assert(seen.some(t => t.includes(MARK + '-ONE')) && seen.some(t => t.includes(MARK + '-TWO')), 'tabs not restored with their text: ' + JSON.stringify(seen))
        const now = await win.evaluate(() => localStorage.getItem('notepad-flux-secure-key'))
        assert(now, 'secure key copy vanished after loading with this build')
        return 'restored both tabs; secure key ' + (now === oldKey ? 'unchanged' : 'rewritten (keyring asked re-encrypt)')
    } finally { await app.close().catch(() => {}) }
})
} catch (e) { await scenarioCrashed('legacykey', e) } finally { await reap('legacykey') }

// ---------------------------------------------------------------- scenario: File > Recent under a real pointer and during a slow session load
if (want('recentmenu')) try {
    const Ur = tmp('nf-rm-u-'), Wr = tmp('nf-rm-w-'); cleanup.push(Ur, Wr)
    const RA = join(Wr, 'alpha.md'), RB = join(Wr, 'beta.md'); writeFileSync(RA, 'alpha\n'); writeFileSync(RB, 'beta\n')
    let rr = await L(Ur)
    await ui.openViaDialog(rr.app, rr.win, RA); await waitFor(async () => (await ui.activeTitle(rr.win)) === 'alpha.md', { what: 'alpha open' }); await sleep(1500)
    await check('RECENT-MOUSE-1', 'recent', 'File > Recent: a pointer moving 1px at a time from the Recent row into the submenu keeps it open all the way (no dead strip), and the entry under it can be clicked', async () => {
        const { app, win } = rr
        await win.keyboard.press('Control+n'); await sleep(400)
        assert((await ui.activeTitle(win)) !== 'alpha.md', 'precondition: another tab is active')
        await ui.openRecentMenu(win)
        const closed = await ui.slowPointerIntoSubmenu(win)
        assert(closed.length === 0, 'submenu closed under the moving pointer at ' + closed.slice(0, 6).join(' ') + (closed.length > 6 ? ' ... (' + closed.length + ' px)' : ''))
        await win.mouse.down(); await win.mouse.up()
        await waitFor(async () => (await ui.activeTitle(win)) === 'alpha.md', { what: 'alpha.md focused by a plain mouse click on the entry the pointer reached' })
    })
    await ui.closeViaX(rr.app); await rr.app.close().catch(() => {})
    // The saved session (stored key + alpha.md in Recent) is reloaded with a slow keyring decrypt (RACE-3s / CLOSE-LOAD mechanism),
    // and a file is opened while that load is still running.
    await check('RECENT-LOAD-1', 'recent', 'a file opened while the session load is still running is in File > Recent afterwards, ahead of the saved entries, and still there after a relaunch', async () => {
        const { app, win } = await L(Ur, { settle: 0 })
        try {
            await app.evaluate(({ ipcMain, safeStorage }) => {
                ipcMain.removeHandler('safe-storage-decrypt')
                ipcMain.handle('safe-storage-decrypt', async (e, b64) => { await new Promise(r => setTimeout(r, 2500)); return (await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'))).result })
            })
            await win.reload({ waitUntil: 'domcontentloaded' })
            await win.locator('.cm-content').waitFor({ timeout: 8000 })
            await app.evaluate(() => { delete globalThis.__openArgs })
            await ui.openViaDialog(app, win, RB)
            // a reload can drop the first Ctrl+O (RACE-3s): main's dialog stub records __openArgs once the shortcut was handled
            for (let n = 0; n < 40 && !(await app.evaluate(() => globalThis.__openArgs)); n++) { await win.keyboard.press('Control+o'); await sleep(150) }
            await waitFor(async () => (await ui.tabsInfo(win)).some(t => t.title === 'beta.md'), { what: 'beta open' })
            assert(!(await ui.tabsInfo(win)).some(t => t.title === 'alpha.md'), 'precondition: session load already finished (alpha.md restored), test would not exercise the race')
            await waitFor(async () => (await ui.tabsInfo(win)).some(t => t.title === 'alpha.md'), { timeout: 15000, what: 'session load to finish' }); await sleep(500)
            await ui.openRecentMenu(win); const names = await ui.recentNames(win); await win.keyboard.press('Escape'); await win.mouse.click(600, 785)
            eq(names.slice(0, 2), ['beta.md', 'alpha.md'], 'Recent after the load: ' + JSON.stringify(names))
            await sleep(1500); await ui.closeViaX(app)
        } finally { await app.close().catch(() => {}) }
        const r2 = await L(Ur)
        try { await ui.openRecentMenu(r2.win); eq((await ui.recentNames(r2.win)).slice(0, 2), ['beta.md', 'alpha.md'], 'Recent after relaunch') } finally { await r2.app.close().catch(() => {}) }
    })
} catch (e) { await scenarioCrashed('recentmenu', e) } finally { await reap('recentmenu') }

// ---------------------------------------------------------------- scenario: close while the session load is still running
if (want('closeload')) try {
// Cold boot with a slow keyring: the session load (which decrypts the stored key first) is still running when the user types and closes.
// The slow decrypt is the RACE-3s mechanism (ipcMain override from the test side, no app hook), 2s per call (the long-wait cases are in `closewait`).
for (const via of ['x', 'menu-exit', 'menu-close-window']) {
    const Ub = tmp('nf-cl-base-'), Uc = tmp('nf-cl-u-'); cleanup.push(Ub, Uc)
    const MARK = 'EARLYCLOSE' + via.replace(/\W/g, '').toUpperCase() + Math.random().toString(36).slice(2, 7).toUpperCase()
    { // profile with a stored key and one saved tab
        const { app, win } = await L(Ub)
        await ui.typeAtEnd(win, 'BASE-TAB-TEXT'); await sleep(1500); await ui.closeViaX(app); await app.close().catch(() => {})
    }
    cpSync(Ub, Uc, { recursive: true })
    await check('CLOSE-LOAD-' + via, 'close', `typing then closing (${via}) while the session load is still running (slow keyring decrypt): the text survives relaunch`, async () => {
        const { app, win } = await L(Uc, { settle: 0 })
        let res
        try {
            await app.evaluate(({ ipcMain, safeStorage }) => {
                ipcMain.removeHandler('safe-storage-decrypt')
                ipcMain.handle('safe-storage-decrypt', async (e, b64) => { await new Promise(r => setTimeout(r, 2000)); return (await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'))).result })
            })
            await win.reload({ waitUntil: 'domcontentloaded' })
            await win.locator('.cm-content').waitFor({ timeout: 8000 })
            await ui.typeAtEnd(win, MARK)
            assert(!(await ui.tabsInfo(win)).some(t => /BASE-TAB/.test(t.title)), 'precondition: session load already finished, test would not exercise the race')
            const proc = app.process(); const exited = new Promise(r => proc.once('exit', r)); const t0 = Date.now()
            if (via === 'x') await ui.closeViaX(app)
            else { await win.getByText('File', { exact: true }).first().click(); await win.getByText(via === 'menu-exit' ? 'Exit' : 'Close Window', { exact: true }).click() }
            await Promise.race([exited, sleep(15000)]); res = { exited: proc.exitCode !== null || proc.signalCode !== null, ms: Date.now() - t0 }
        } finally { await app.close().catch(() => {}) }
        assert(res.exited, 'app did not exit within 15s')
        assert(!logOf(Uc).includes('did not confirm session flush'), 'handshake timed out')
        const r2 = await L(Uc); await sleep(1500)
        try {
            const tabs = await ui.tabsInfo(r2.win); const seen = []
            for (let i = 0; i < tabs.length; i++) { await r2.win.locator('[class*=tabsList] > div').nth(i).click(); await sleep(300); seen.push(await ui.editorText(r2.win)) }
            assert(seen.some(t => t.includes(MARK)), `typed text lost after close-during-load (window closed in ${res.ms}ms); tabs after relaunch: ${JSON.stringify(seen.map(t => t.slice(0, 30)))}`)
            assert(seen.some(t => t.includes('BASE-TAB-TEXT')), 'previously saved tab lost')
        } finally { await r2.app.close().catch(() => {}) }
        return res.ms + 'ms'
    })
}
} catch (e) { await scenarioCrashed('closeload', e) } finally { await reap('closeload') }

// ---------------------------------------------------------------- scenario: close waits for a slow save (no forced close; user is asked after 15s)
if (want('closewait')) try {
// Same slow-keyring mechanism as closeload, but the decrypt is held far longer than the old 3s limit, or never released.
// main.js asks (dialog.showMessageBox, stubbed here: the real one is native) only after CLOSE_ASK_AFTER_MS = 15000.
const Ub = tmp('nf-cw-base-'); cleanup.push(Ub)
{
    const { app, win } = await L(Ub)
    await ui.typeAtEnd(win, 'BASE-TAB-TEXT'); await sleep(1500); await ui.closeViaX(app); await app.close().catch(() => {})
}
// holdMs: number = decrypt takes that long; null = blocked until globalThis.__open() is called
// answers: showMessageBox responses in order (last repeats); stub accepts both (opts) and (window, opts)
async function slowClose(Uc, holdMs, answers) {
    const MARK = 'CLOSEWAIT' + Math.random().toString(36).slice(2, 8).toUpperCase()
    const { app, win } = await L(Uc, { settle: 0 })
    await app.evaluate(({ ipcMain, safeStorage, dialog }, { holdMs, answers }) => {
        globalThis.__open = () => {}
        const gate = new Promise(r => { globalThis.__open = r })
        globalThis.__asks = []
        ipcMain.removeHandler('safe-storage-decrypt')
        ipcMain.handle('safe-storage-decrypt', async (e, b64) => {
            await (holdMs === null ? gate : new Promise(r => setTimeout(r, holdMs)))
            return (await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'))).result
        })
        dialog.showMessageBox = (...a) => {
            const opts = a.find(x => x && typeof x === 'object' && 'buttons' in x)
            globalThis.__asks.push({ buttons: opts.buttons, at: Date.now(), hasSignal: !!opts.signal })
            const ans = answers[Math.min(globalThis.__asks.length - 1, answers.length - 1)]
            // -1: a dialog the user never answers; like the real one it rejects when main aborts it
            if (ans === -1) return new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
            return Promise.resolve({ response: ans, checkboxChecked: false })
        }
    }, { holdMs, answers })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.locator('.cm-content').waitFor({ timeout: 8000 })
    await ui.typeAtEnd(win, MARK)
    assert(!(await ui.tabsInfo(win)).some(t => /BASE-TAB/.test(t.title)), 'precondition: session load already finished, test would not exercise the wait')
    const asks = () => app.evaluate(() => globalThis.__asks).catch(() => null)
    const proc = app.process(); const exited = new Promise(r => proc.once('exit', r))
    const t0 = Date.now()
    const closing = app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && /index\.html/.test(w.webContents.getURL()))?.close()
    }).catch(() => {})
    const shown = async () => (await win.locator('[data-testid="saving-on-close"]').first().innerText({ timeout: 2500 }).catch(() => null))
    return { app, win, MARK, asks, proc, exited, t0, closing, shown, exitedYet: () => proc.exitCode !== null || proc.signalCode !== null }
}
async function survives(Uc, MARK) {
    const r2 = await L(Uc); await sleep(1500)
    try {
        const tabs = await ui.tabsInfo(r2.win); const seen = []
        for (let i = 0; i < tabs.length; i++) { await r2.win.locator('[class*=tabsList] > div').nth(i).click(); await sleep(300); seen.push(await ui.editorText(r2.win)) }
        return seen.some(t => t.includes(MARK))
    } finally { await r2.app.close().catch(() => {}) }
}
const copyProfile = (tag) => { const Uc = tmp('nf-cw-' + tag + '-'); cleanup.push(Uc); cpSync(Ub, Uc, { recursive: true }); return Uc }

await check('CLOSE-WAIT-a', 'close', 'a save/load that takes 6.5s (past the old 3s limit): window stays open, shows "Saving your tabs", closes after it, no prompt, text survives relaunch', async () => {
    const Uc = copyProfile('a')
    const c = await slowClose(Uc, 6500, [0])
    try {
        await sleep(600) // past the 400ms indicator delay
        const txt = await c.shown(); assert(txt && /Saving your tabs/.test(txt), 'indicator [data-testid=saving-on-close] not visible during the wait: ' + JSON.stringify(txt))
        const role = await c.win.locator('[data-testid="saving-on-close"]').first().getAttribute('role').catch(() => null); eq(role, 'status', 'indicator role')
        await Promise.race([c.exited, sleep(20000)])
        const ms = Date.now() - c.t0
        assert(c.exitedYet(), 'app did not exit within 20s')
        assert(ms > 3500, 'closed after ' + ms + 'ms: forced before the slow save finished (old 3s fallback?)')
        const t = logOf(Uc); assert(!t.includes('did not confirm session flush'), 'handshake log says the flush was not confirmed')
        assert(await survives(Uc, c.MARK), 'typed text lost after a slow close')
        return ms + 'ms'
    } finally { await c.app.close().catch(() => {}) }
})

await check('CLOSE-WAIT-b', 'close', 'a save that never finishes: no prompt before 15s; at ~15s the keep-waiting/close-without-saving prompt appears; "Close without saving" closes the window and logs it', async () => {
    const Uc = copyProfile('b')
    const c = await slowClose(Uc, null, [1])
    try {
        await sleep(600)
        assert(/Saving your tabs/.test(await c.shown() ?? ''), 'indicator not visible during the wait')
        await sleep(9000) // ~10s into the wait: still silent and open
        eq(await c.asks(), [], 'prompt shown before 15s')
        assert(!c.exitedYet(), 'window closed on its own at 10s')
        await Promise.race([c.exited, sleep(15000)])
        const ms = Date.now() - c.t0
        assert(c.exitedYet(), 'app still running 25s into a stuck save after answering "Close without saving"')
        assert(ms >= 14000 && ms < 21000, 'prompt/close at ' + ms + 'ms, expected ~15s')
        const t = logOf(Uc)
        assert(t.includes('did not confirm session flush; user chose to close without saving'), 'user-chose line missing from log')
        return 'closed at ' + ms + 'ms'
    } finally { await c.app.close().catch(() => {}) }
})

await check('CLOSE-WAIT-c', 'close', 'prompt answered "Keep waiting", then the save completes: asked once, buttons are Keep waiting/Close without saving, window closes, text survives relaunch, no user-chose line', async () => {
    const Uc = copyProfile('c')
    const c = await slowClose(Uc, null, [0])
    try {
        await waitFor(async () => (await c.asks())?.length >= 1, { timeout: 20000, every: 250, what: 'prompt after 15s' })
        const asks = await c.asks(); eq(asks.length, 1, 'prompt count'); eq(asks[0].buttons, ['Keep waiting', 'Close without saving'], 'buttons')
        assert(asks[0].at - c.t0 >= 14000, 'prompt came after only ' + (asks[0].at - c.t0) + 'ms')
        assert(!c.exitedYet(), '"Keep waiting" closed the window')
        assert(/Saving your tabs/.test(await c.shown() ?? ''), 'indicator gone after "Keep waiting"')
        await c.app.evaluate(() => globalThis.__open())
        await Promise.race([c.exited, sleep(15000)])
        assert(c.exitedYet(), 'window did not close after the save completed')
        const ms = Date.now() - c.t0; assert(ms < 28000, 'closed at ' + ms + 'ms: waited for a second prompt cycle (asked again?)')
        const t = logOf(Uc); assert(!t.includes('did not confirm session flush'), 'log says flush unconfirmed / user chose close')
        assert(await survives(Uc, c.MARK), 'typed text lost although the save completed')
        return 'closed at ' + ms + 'ms'
    } finally { await c.app.close().catch(() => {}) }
})
await check('CLOSE-WAIT-d', 'close', 'prompt left open (user away) and the save then completes: the prompt is aborted and the window closes without any answer', async () => {
    const Uc = copyProfile('d')
    const c = await slowClose(Uc, null, [-1])
    try {
        await waitFor(async () => (await c.asks())?.length >= 1, { timeout: 20000, every: 250, what: 'prompt after 15s' })
        assert((await c.asks())[0].hasSignal, 'prompt has no AbortSignal: it could not be dismissed when the save finishes')
        await c.app.evaluate(() => globalThis.__open())
        await Promise.race([c.exited, sleep(15000)])
        assert(c.exitedYet(), 'window did not close after the save completed while the prompt was open')
        assert(!logOf(Uc).includes('user chose to close without saving'), 'log claims the user chose to close')
        assert(await survives(Uc, c.MARK), 'typed text lost although the save completed')
        return 'closed at ' + (Date.now() - c.t0) + 'ms'
    } finally { await c.app.close().catch(() => {}) }
})

await check('CLOSE-WAIT-e', 'close', 'renderer crashes during a stuck close: window/app closes promptly, no prompt', async () => {
    const Uc = copyProfile('e')
    const c = await slowClose(Uc, null, [0])
    try {
        await sleep(1500)
        await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => /index\.html/.test(w.webContents.getURL()))?.webContents.forcefullyCrashRenderer()).catch(() => {})
        await Promise.race([c.exited, sleep(12000)])
        assert(c.exitedYet(), 'app still running 12s after the renderer crashed during a pending close')
        assert(Date.now() - c.t0 < 16000, 'took ' + (Date.now() - c.t0) + 'ms')
        return 'closed at ' + (Date.now() - c.t0) + 'ms'
    } finally { await c.app.close().catch(() => {}) }
})
} catch (e) { await scenarioCrashed('closewait', e) } finally { await reap('closewait') }

if (want('updates')) try {
// U1 (Docs/internal/update-spec.md): main/preload wiring that unit tests cannot reach.

const UP = tmp('nf-upd-'); cleanup.push(UP)
const { app, win } = await L(UP)
try {
    const SHAPE = (s) => { assert(s && typeof s === 'object', 'status not an object: ' + JSON.stringify(s)); eq(Object.keys(s).sort(), ['error', 'percent', 'state', 'version'], 'status keys'); assert(['unsupported', 'idle', 'checking', 'available', 'not-available', 'downloading', 'downloaded', 'error'].includes(s.state), 'bad state ' + s.state) }
    const errs0 = pageErrors.length
    await check('UPDAPI-1', 'updates', 'preload exposes updates API; installed (NSIS) app has an ACTIVE updater: valid status shape, state other than unsupported', async () => {
        const api = await win.evaluate(() => Object.keys(window.electronAPI?.updates || {}).sort())
        eq(api, ['check', 'download', 'getStatus', 'install', 'onStatus'], 'updates API keys')
        const s = await win.evaluate(() => window.electronAPI.updates.getStatus())
        SHAPE(s); assert(s.state !== 'unsupported', 'installed app reported unsupported')
        assert(pageErrors.length === errs0, 'page errors: ' + pageErrors.slice(errs0).join(' | '))
        return 'state ' + s.state
    })
    await check('UPDAPI-2', 'updates', 'Settings > About shows the update button with a spec label, View Releases stays (no download triggered)', async () => {
        await win.locator('button[title="Settings"]').click()
        const btn = win.locator('[data-testid="update-button"]')
        await btn.waitFor({ timeout: 5000 })
        const label = (await btn.innerText()).trim()
        assert(/^(Check for updates|Checking…|Update to v\S+|Downloading… \d+%|Restart to update|Up to date)$/.test(label), 'unexpected label: ' + label)
        assert(await win.getByText('View Releases').isVisible(), 'View Releases not visible')
        assert(pageErrors.length === errs0, 'page errors: ' + pageErrors.slice(errs0).join(' | '))
        return 'label "' + label + '"'
    })
} finally { await app.close().catch(() => {}) }
} catch (e) { await scenarioCrashed('updates', e) } finally { await reap('updates') }

// ---------------------------------------------------------------- scenario: session data path + size + Open folder (S1, Docs/internal/data-path-spec.md)
if (want('datainfo')) try {
    const Ud = tmp('nf-di-u-'), Xd = tmp('nf-di-x-'); cleanup.push(Ud, Xd)
    const { app, win } = await L(Ud)
    const errs0 = pageErrors.length
    // du-style: sum of regular-file sizes (lstat, symlinks not followed, unreadable skipped) under the folder
    const du = (d) => { let n = 0; const go = (p) => { let es; try { es = readdirSync(p, { withFileTypes: true }) } catch { return } for (const e of es) { const f = join(p, e.name); try { if (e.isDirectory()) go(f); else { const s = lstatSync(f); if (s.isFile()) n += s.size } } catch { /* vanished */ } } }; go(d); return n }
    const UNITS = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }
    const openSettings = async () => { await win.locator('button[title="Settings"]').click(); await win.getByText('Clear saved session').waitFor({ timeout: 5000 }) }
    const closeSettings = () => win.locator('[class*=backButton]').click()
    const sizeText = async () => { const t = await win.locator('[class*=overlay]').getByText(/^\d+(\.\d)? (B|KB|MB|GB)$|^Size unavailable$|^Calculating…$/).first().innerText({ timeout: 5000 }); return t.trim() }
    const sizeBytes = (t) => { const m = /^(\d+(?:\.\d)?) (B|KB|MB|GB)$/.exec(t); assert(m, 'not a formatted size: ' + JSON.stringify(t)); return Number(m[1]) * UNITS[m[2]] }
    const stubOpen = (ret = '') => app.evaluate(({ shell }, r) => { globalThis.__open = []; shell.openPath = async (p) => { globalThis.__open.push(p); return r } }, ret)
    const opened = () => app.evaluate(() => globalThis.__open)
    // Raw ipcRenderer in a throwaway hidden window (custom preload written by the test), so the channels can be hit
    // with arguments / from other pages. The real preload bridge is not reachable from a sub-frame (the mermaid frame
    // has no electronAPI, see MM-*), so a sub-frame sender cannot be produced; a non-own top frame stands in for it.
    const rawPreload = join(Xd, 'raw-preload.cjs')
    writeFileSync(rawPreload, "const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('raw', { invoke: (c, ...a) => ipcRenderer.invoke(c, ...a) })\n")
    const foreign = join(Xd, 'foreign.html'); writeFileSync(foreign, '<!doctype html><title>x</title><p>foreign local file')
    const rawCalls = (url, calls) => app.evaluate(async ({ BrowserWindow }, { preload, url, calls }) => {
        const w = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true } })
        try {
            await w.loadURL(url)
            const out = []
            for (const [ch, ...a] of calls) out.push(await w.webContents.executeJavaScript(`window.raw.invoke(${JSON.stringify(ch)}, ...${JSON.stringify(a)}).then(v => ({ ok: v }), e => ({ err: String((e && e.message) || e) }))`))
            return out
        } finally { w.destroy() }
    }, { preload: rawPreload, url, calls })
    const ownUrl = (await ui.mainWindows(app)).find(w => /index\.html/.test(w.url)).url.split('#')[0].split('?')[0]

    await check('DATA-1', 'datainfo', 'Settings > Session data shows exactly the NOTEPAD_FLUX_USER_DATA folder in a dir=ltr element, plus an Open folder button; no page error', async () => {
        await openSettings()
        const row = win.locator('[class*=overlay] [dir=ltr]').filter({ hasText: Ud })
        await row.first().waitFor({ timeout: 5000 })
        const texts = await win.locator('[class*=overlay] [dir=ltr]').allInnerTexts()
        assert(texts.some(t => t.trim() === Ud), 'no dir=ltr element with exactly ' + Ud + ': ' + JSON.stringify(texts))
        assert(await win.getByRole('button', { name: /open folder/i }).isVisible(), 'Open folder button not visible')
        await win.screenshot({ path: join(shots, `${target}-datainfo-settings.png`) }).catch(() => {})
    }, { smoke: true })
    await check('DATA-2', 'datainfo', 'the size is above 0 and within 5% (+1 decimal of rounding) of a du-style sum the test computes over that folder', async () => {
        await waitFor(async () => /^\d/.test(await sizeText()), { what: 'size loaded' })
        const t = await sizeText()
        const api = await win.evaluate(() => window.electronAPI.getDataInfo())
        const lo = Math.min(du(Ud), api.bytes), hi = Math.max(du(Ud), api.bytes)   // the app keeps writing; bracket it
        assert(api.bytes > 0, 'getDataInfo bytes ' + api.bytes)
        eq(api.path, Ud, 'getDataInfo path')
        const shown = sizeBytes(t); const unit = UNITS[t.split(' ')[1]]
        assert(shown > 0, 'size shown as ' + t)
        assert(shown >= lo * 0.95 - unit * 0.05 && shown <= hi * 1.05 + unit * 0.05, `shown ${t} (${shown} B) vs du ${lo}..${hi} B`)
        assert(api.bytes >= lo * 0.95 && api.bytes <= hi * 1.05, `getDataInfo bytes ${api.bytes} vs du ${lo}..${hi}`)
        return `${t}; du ${lo}..${hi} B`
    })
    await check('DATA-3', 'datainfo', 'Open folder calls shell.openPath once with exactly the userData path (stubbed: nothing really opens)', async () => {
        await stubOpen()
        await win.getByRole('button', { name: /open folder/i }).click()
        await waitFor(async () => (await opened()).length === 1, { what: 'openPath call' })
        await sleep(300)
        eq(JSON.stringify(await opened()), JSON.stringify([Ud]), 'openPath calls')
    })
    await check('DATA-4', 'datainfo', 'reopening Settings asks again: a 3 MB file added to the folder makes the size grow by about 3 MB', async () => {
        const before = sizeBytes(await sizeText())
        await closeSettings(); writeFileSync(join(Ud, 'nf-data-grow.bin'), Buffer.alloc(3 * 1024 * 1024, 1))
        await openSettings()
        await waitFor(async () => { const t = await sizeText(); return /^\d/.test(t) && sizeBytes(t) - before > 2.5 * 1024 * 1024 }, { what: 'size grew after reopen' })
        const grew = sizeBytes(await sizeText()) - before
        assert(grew < 3.6 * 1024 * 1024, 'grew by ' + grew)
        rmSync(join(Ud, 'nf-data-grow.bin'), { force: true })
    })
    await check('DATA-5', 'datainfo', 'preload bridge: openDataFolder drops any argument the page passes (still only userData)', async () => {
        await stubOpen()
        const r = await win.evaluate(async () => window.electronAPI.openDataFolder('/etc'))
        eq(JSON.stringify(await opened()), JSON.stringify([Ud]), 'openPath calls')
        assert(r && r.ok === true, 'result ' + JSON.stringify(r))
        await win.evaluate(async () => window.electronAPI.getDataInfo('/etc'))   // must not throw either
    })
    await check('DATA-6', 'datainfo', 'own page, raw channel: get-data-info returns {path, bytes}; open-data-folder("/etc") (and other junk) still opens only userData; a failed openPath comes back as { ok: false, error: <openPath string> }', async () => {
        await stubOpen()
        const [info, o1, o2, o3] = await rawCalls(ownUrl, [['get-data-info'], ['open-data-folder', '/etc'], ['open-data-folder', { path: '/etc' }, '/'], ['open-data-folder']])
        assert(!info.err && info.ok.path === Ud && info.ok.bytes > 0, 'get-data-info ' + JSON.stringify(info))
        for (const o of [o1, o2, o3]) assert(!o.err && o.ok && o.ok.ok === true, 'open-data-folder ' + JSON.stringify(o))
        eq(JSON.stringify(await opened()), JSON.stringify([Ud, Ud, Ud]), 'openPath calls')
        await stubOpen('Failed to open path')
        const [bad] = await rawCalls(ownUrl, [['open-data-folder']])
        eq(JSON.stringify(bad), JSON.stringify({ ok: { ok: false, error: 'Failed to open path' } }), 'openPath error shape { ok: false, error }')
    })
    await check('DATA-7', 'datainfo', 'a page that is not the app (data: URL, other local file:) is denied on both channels with "Access denied"; nothing is opened', async () => {
        await stubOpen()
        for (const url of ['data:text/html,<p>other-origin', 'file://' + (process.platform === 'win32' ? '/' : '') + foreign.replace(/\\/g, '/')]) {
            const [a, b] = await rawCalls(url, [['get-data-info'], ['open-data-folder']])
            assert(a.err && /Access denied/.test(a.err), url + ' get-data-info: ' + JSON.stringify(a))
            assert(b.err && /Access denied/.test(b.err), url + ' open-data-folder: ' + JSON.stringify(b))
        }
        eq((await opened()).length, 0, 'openPath calls from denied senders')
    })
    await check('DATA-9', 'datainfo', 'symlinks / junctions inside the folder are not followed: a link to a folder holding a 5 MB file adds (almost) nothing to the size', async () => {
        const big = tmp('nf-di-big-'); cleanup.push(big); writeFileSync(join(big, 'big.bin'), Buffer.alloc(5 * 1024 * 1024, 2))
        const link = join(Ud, 'nf-data-link'); symlinkSync(big, link, 'junction')
        try {
            const api = await win.evaluate(() => window.electronAPI.getDataInfo())
            const base = du(Ud)   // du skips links too; the app may write a little meanwhile
            assert(api.bytes < base + 1024 * 1024, `getDataInfo ${api.bytes} B vs du ${base} B: the link target (5 MB) was followed`)
        } finally { rmSync(link, { force: true, recursive: false }) }
    })
    await check('DATA-10', 'datainfo', '50 concurrent getDataInfo() calls share one in-flight walk: all resolve to the same {path, bytes, truncated}, and main.log gains at most 2 "data-info walk" lines', async () => {
        const walks = () => (logOf(Ud).match(/data-info walk/g) || []).length
        await sleep(500); const w0 = walks()
        const rs = await win.evaluate(() => Promise.all(Array.from({ length: 50 }, () => window.electronAPI.getDataInfo())))
        await sleep(800)
        eq(rs.length, 50, 'results')
        const first = JSON.stringify(rs[0]); assert(rs[0].bytes > 0 && rs[0].path, 'first result ' + first)
        assert(rs.every(r => JSON.stringify(r) === first), 'results differ: ' + [...new Set(rs.map(r => JSON.stringify(r)))].join(' | '))
        const n = walks() - w0
        assert(n >= 1 && n <= 2, n + ' "data-info walk" lines in main.log for 50 concurrent calls (want 1..2)')
        return n + ' walk(s)'
    })
    await check('DATA-11', 'datainfo', 'a hardlink is counted once: a 3 MB file plus a hardlink to it grows the size by about 3 MB, not 6', async () => {
        const before = (await win.evaluate(() => window.electronAPI.getDataInfo())).bytes
        const a = join(Ud, 'nf-hard-a.bin'), b = join(Ud, 'nf-hard-b.bin')
        writeFileSync(a, Buffer.alloc(3 * 1024 * 1024, 3)); linkSync(a, b)
        try {
            const after = (await win.evaluate(() => window.electronAPI.getDataInfo())).bytes
            const grew = after - before
            assert(grew > 2.9 * 1024 * 1024, 'grew only ' + grew)
            assert(grew < 3.5 * 1024 * 1024, 'grew by ' + grew + ' B: the hardlink was counted twice')
        } finally { rmSync(a, { force: true }); rmSync(b, { force: true }) }
    })
    await check('DATA-12', 'datainfo', 'many distinct files are all counted (guards the dev:ino dedupe against id collisions, e.g. NTFS file ids above 2^53): 400 files of 1 KB grow the size by about 400 KB', async () => {
        const before = (await win.evaluate(() => window.electronAPI.getDataInfo())).bytes
        const d = join(Ud, 'nf-many'); mkdirSync(d)
        for (let i = 0; i < 400; i++) writeFileSync(join(d, 'f' + i), Buffer.alloc(1024, i % 251))
        try {
            const after = (await win.evaluate(() => window.electronAPI.getDataInfo())).bytes
            const grew = after - before
            assert(grew >= 400 * 1024 * 0.97, 'grew only ' + grew + ' B of ' + 400 * 1024 + ': files were skipped (id collision?)')
            assert(grew < 400 * 1024 + 256 * 1024, 'grew by ' + grew)
        } finally { rmSync(d, { recursive: true, force: true }) }
    })
    await check('DATA-8', 'datainfo', 'no page errors during the scenario', async () => {
        assert(pageErrors.length === errs0, 'page errors: ' + pageErrors.slice(errs0).join(' | '))
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('datainfo', e) } finally { await reap('datainfo') }

// ---------------------------------------------------------------- scenario: pdf (P1, BACKLOG row P1)
// Export to PDF goes through main's print-to-pdf (webContents.printToPDF): a long doc must export, small, with selectable text.
if (want('pdf')) try {
    const Up = tmp('nf-pdf-u-'), Wp = tmp('nf-pdf-w-'); cleanup.push(Up, Wp)
    const { app, win } = await L(Up)
    const errs0 = pageErrors.length
    // Windows: pdftotext/pdfinfo (poppler) are not part of the VM image. Without them the text checks skip loudly (not-automatable), PDF-2/PDF-3 still run.
    const poppler = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); execFileSync('pdfinfo', ['-v'], { stdio: 'ignore' }); return true } catch { return false } })()
    const pcheck = poppler ? check : (id, area, what) => na(id, area, what, 'SKIPPED: pdftotext/pdfinfo (poppler) not on PATH on this machine; install poppler (e.g. choco install poppler) and rerun --only=pdf')
    const MARK = 'PDFENDMARKER7Q4Z'
    const parts = []
    for (let i = 1; i <= 120; i++) {
        parts.push(`## Section ${i}\n`, `Paragraph ${i}: ` + 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor. '.repeat(5) + '\n')
        if (i === 60) parts.push('| Name | Value |\n| --- | --- |\n| alpha | 1 |\n| beta | 2 |\n', 'זוהי פסקה בעברית כדי לבדוק כיוון טקסט בקובץ ה-PDF שנוצר.\n')
    }
    parts.push(`last line ${MARK}\n`)
    const md = parts.join('\n')
    assert(Buffer.byteLength(md) >= 40 * 1024, 'fixture too small: ' + Buffer.byteLength(md))
    const f = join(Wp, 'long.md'); writeFileSync(f, md)
    await ui.openViaDialog(app, win, f)
    await waitFor(async () => (await ui.activeTitle(win)) === 'long.md', { what: 'tab long.md' })
    // Raw ipcRenderer in a throwaway hidden window (see DATA-*): the real bridge is not reachable from a foreign page.
    const rawPreload = join(Wp, 'raw-preload.cjs')
    writeFileSync(rawPreload, "const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('raw', { invoke: (c, ...a) => ipcRenderer.invoke(c, ...a) })\n")
    const rawCall = (url, ch) => app.evaluate(async ({ BrowserWindow }, { preload, url, ch }) => {
        const w = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true } })
        try {
            await w.loadURL(url)
            return await w.webContents.executeJavaScript(`window.raw.invoke(${JSON.stringify(ch)}).then(v => ({ ok: true }), e => ({ err: String((e && e.message) || e) }))`)
        } finally { w.destroy() }
    }, { preload: rawPreload, url, ch })

    await pcheck('PDF-1', 'pdf', 'a >= 40 KB doc (headings, table, Hebrew, marker on the last line) exported via File > Export to PDF: file starts %PDF, < 5 MB, pdftotext finds the last-line marker (selectable text, not a raster)', async () => {
        const dst = join(Wp, 'long-out.pdf'); await ui.stubSave(app, dst)
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to PDF', { exact: true }).click()
        await waitFor(() => existsSync(dst) && readFileSync(dst).length > 100, { timeout: 90000, what: 'Export to PDF file' })
        await sleep(500)
        const b = readFileSync(dst)
        eq(b.subarray(0, 4).toString('latin1'), '%PDF', 'magic')
        assert(b.length < 5 * 1024 * 1024, 'PDF is ' + b.length + ' B, expected < 5 MB')
        const txt = execFileSync('pdftotext', [dst, '-']).toString('utf8')
        assert(txt.includes(MARK), 'last-line marker missing from pdftotext output (' + txt.length + ' chars)')
        assert(txt.includes('Section 1') && txt.includes('Section 120'), 'first/last section headings missing')
        assert((await win.locator('#print-container').count()) === 0, '#print-container left mounted')
    })
    // P2: one export, reused by PDF-4..6. Print itself calls window.print (native dialog), so these checks on the shared Print page stand in for it.
    const dst2 = join(Wp, 'layout-out.pdf')
    let pages = 0
    const pageTxt = (k) => execFileSync('pdftotext', ['-f', String(k), '-l', String(k), dst2, '-']).toString('utf8')
    await pcheck('PDF-4', 'pdf', 'every page k of the exported long doc shows "Page k of M" (M = pdfinfo page count, margin-box counter)', async () => {
        await ui.stubSave(app, dst2)
        await win.getByText('File', { exact: true }).first().click(); await win.getByText('Export to PDF', { exact: true }).click()
        await waitFor(() => existsSync(dst2) && readFileSync(dst2).length > 100, { timeout: 90000, what: 'Export to PDF file (layout)' })
        await sleep(500)
        pages = Number(/^Pages:\s+(\d+)/m.exec(execFileSync('pdfinfo', [dst2]).toString('utf8'))[1])
        assert(pages > 1, 'expected a multi-page PDF, got ' + pages)
        for (let k = 1; k <= pages; k++) assert(pageTxt(k).includes(`Page ${k} of ${pages}`), `page ${k} lacks "Page ${k} of ${pages}": ` + JSON.stringify(pageTxt(k).slice(-80)))
    })
    await pcheck('PDF-5', 'pdf', 'the tab title "long.md" appears exactly once in the whole PDF text, on page 1 (not repeated per page)', async () => {
        assert(pages > 0, 'PDF-4 did not produce a PDF')
        const all = execFileSync('pdftotext', [dst2, '-']).toString('utf8')
        eq(all.split('long.md').length - 1, 1, 'occurrences of the title in the PDF')
        assert(pageTxt(1).includes('long.md'), 'title not on page 1')
    })
    await pcheck('PDF-6', 'pdf', 'on page 1 the title box overlaps no other word box (header not drawn over body text)', async () => {
        assert(pages > 0, 'PDF-4 did not produce a PDF')
        const xml = execFileSync('pdftotext', ['-bbox', '-f', '1', '-l', '1', dst2, '-']).toString('utf8')
        const words = [...xml.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)].map((m) => ({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], t: m[5] }))
        const title = words.filter((w) => w.t.includes('long.md'))
        eq(title.length, 1, 'title word boxes on page 1')
        const T = title[0]
        const hit = words.filter((w) => w !== T && w.x0 < T.x1 && w.x1 > T.x0 && w.y0 < T.y1 && w.y1 > T.y0)
        assert(hit.length === 0, 'title overlaps: ' + hit.map((w) => w.t).join(' '))
    })
    await pcheck('PDF-7', 'pdf', 'no app UI text in the exported PDF: the "Exporting to PDF..." toast (fixed, .toast.show visibility:visible beats `body *` hidden) is not printed on any page', async () => {
        assert(pages > 0, 'PDF-4 did not produce a PDF')
        const all = execFileSync('pdftotext', [dst2, '-']).toString('utf8')
        assert(!/Exporting\s+to\s+PDF/.test(all), 'toast text "Exporting to PDF" found in PDF (' + (all.match(/Exporting\s+to\s+PDF/g) || []).length + ' times)')
    })
    await check('PDF-2', 'pdf', 'a page that is not the app (data: URL, other local file:) is denied on print-to-pdf with "Access denied"', async () => {
        const foreign = join(Wp, 'foreign.html'); writeFileSync(foreign, '<!doctype html><title>x</title><p>foreign local file')
        for (const url of ['data:text/html,<p>other-origin', 'file://' + (process.platform === 'win32' ? '/' : '') + foreign.replace(/\\/g, '/')]) {
            const r = await rawCall(url, 'print-to-pdf')
            assert(r.err && /Access denied/.test(r.err), url + ': ' + JSON.stringify(r))
        }
    })
    await check('PDF-3', 'pdf', 'no page errors during the scenario', async () => {
        assert(pageErrors.length === errs0, 'page errors: ' + pageErrors.slice(errs0).join(' | '))
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('pdf', e) } finally { await reap('pdf') }

// ---------------------------------------------------------------- scenario: this version's changelog in Settings > About (S2, Docs/internal/changelog-about-spec.md)
if (want('changelog')) try {
    const Uc = tmp('nf-cl-u-'); cleanup.push(Uc)
    const { app, win } = await L(Uc)
    const errs0 = pageErrors.length
    // Independent of the app's helper on purpose: the built version's `## [X] <sep> date` section, straight from the checkout's CHANGELOG.md.
    const ver = await app.evaluate(({ app: a }) => a.getVersion())
    const md = readFileSync(join(here, '../../CHANGELOG.md'), 'utf8').replace(/\r\n/g, '\n')
    const esc = ver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const m = new RegExp('^## \\[' + esc + '\\][ \\t]*[-–—][^\\n]*\\n([\\s\\S]*?)(?=\\n## \\[|(?![\\s\\S]))', 'm').exec(md)
    const body = m ? m[1].trim() : null
    const heading = body && (/^###\s+(.+)$/m.exec(body) || [])[1]
    const link = body && (/\]\((https?:\/\/[^)\s]+)\)/.exec(body) || [])[1]
    const sec = () => win.locator('[class*=overlay] details').filter({ has: win.locator('summary', { hasText: /What's new in v/ }) })
    const openSettings = async () => { await win.locator('button[title="Settings"]').click(); await win.getByText('Clear saved session').waitFor({ timeout: 5000 }) }

    await check('CL-1', 'changelog', 'Settings > About: "What\'s new in v<built version>" is closed by default and expands to that version\'s CHANGELOG section (a heading read from CHANGELOG.md); a build with no section shows nothing (the block may vanish on first expand)', async () => {
        await openSettings()
        if (body === null) {
            if (await sec().count()) await sec().locator('summary').click()
            await waitFor(async () => (await sec().count()) === 0, { what: 'no changelog block for v' + ver })
            return 'v' + ver + ' has no CHANGELOG section: block absent'
        }
        assert(heading, 'CHANGELOG section of v' + ver + ' has no ### heading to compare against')
        await sec().first().waitFor({ timeout: 5000 })
        eq(await sec().first().evaluate(d => d.open), false, 'details open by default')
        eq((await sec().first().locator('summary').innerText()).trim(), "What's new in v" + ver, 'summary text')
        await sec().first().locator('summary').click()
        await waitFor(async () => (await sec().count()) === 1 && await sec().first().evaluate(d => d.open), { what: 'section open' })
        const h = sec().first().locator('h1,h2,h3,h4,h5,h6').filter({ hasText: heading }).first()
        await h.waitFor({ timeout: 5000 })
        assert((await sec().first().locator('li').count()) >= 1, 'no list items rendered')
        assert(!/Couldn't load the changelog/.test(await sec().first().innerText()), 'load failure shown')
        await win.screenshot({ path: join(shots, `${target}-changelog-settings.png`) }).catch(() => {})
        return 'v' + ver + ' heading "' + heading + '"'
    })
    await check('CL-2', 'changelog', 'clicking an http(s) link inside the section does not navigate the app window: it goes to shell.openExternal (stubbed); every rendered link has target=_blank and rel noopener', async () => {
        if (body === null) return 'no section for v' + ver + ': nothing to click'
        const box = sec().first()
        // Real section may hold no link (1.6.0 has none): add one inside the rendered container so the click still goes through main's handlers.
        const url = link || 'https://example.org/cl-2'
        if (!link) await box.evaluate((d, u) => { const a = document.createElement('a'); a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'cl-2 probe'; (d.querySelector('div') || d).appendChild(a) }, url)
        await app.evaluate(({ shell }) => { globalThis.__ext = []; shell.openExternal = async (u) => { globalThis.__ext.push(u) } })
        const wins0 = (await ui.mainWindows(app)).length
        await box.locator('a[href]').first().waitFor({ timeout: 5000 })
        const bad = await box.evaluate(d => [...d.querySelectorAll('a[href]')].filter(a => a.target !== '_blank' || !/noopener/.test(a.rel)).map(a => a.outerHTML.slice(0, 120)))
        eq(bad.length, 0, 'links without target=_blank + rel noopener: ' + JSON.stringify(bad))
        await box.locator(`a[href="${url}"]`).first().click({ noWaitAfter: true })
        await waitFor(async () => openedUrl((await app.evaluate(() => globalThis.__ext)), url), { what: 'openExternal for ' + url })
        await sleep(500)
        assert(/index\.html/.test(win.url()), 'app window navigated away: ' + win.url())
        eq((await ui.mainWindows(app)).length, wins0, 'app windows after the click')
    })
    await check('CL-3', 'changelog', 'no page errors during the scenario', async () => {
        assert(pageErrors.length === errs0, 'page errors: ' + pageErrors.slice(errs0).join(' | '))
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('changelog', e) } finally { await reap('changelog') }

// ---------------------------------------------------------------- scenario: file associations (B8, Docs/internal/win-assoc-spec.md)
// Assumes a PER-USER NSIS install (registrations under HKCU\Software\Classes) and that `binary` IS the installed exe
// (the one the shell must be told to run). Not meaningful against a --target=unpacked build: nothing is registered, ASSOC-1..4 fail by design.
if (want('assoc')) try {
    const root = 'HKCU\\Software\\Classes\\'
    // Default value of a key, or null when the key/value is absent. execFileSync (no shell): `reg` exits 1 for a missing key.
    // Output: "    (Default)    REG_SZ    <data>". The name column is localized, so match on the type token only; data keeps inner spaces.
    const regDefault = (key) => {
        let out
        try { out = execFileSync('reg', ['query', root + key, '/ve'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null }
        const m = /^\s+.*?\s+REG_(?:EXPAND_)?SZ\s+(.*?)\s*$/m.exec(out)
        return m ? m[1] : null
    }
    const sameExe = (cmd, exe) => cmd !== null && cmd.toLowerCase() === ('"' + exe + '" "%1"').toLowerCase()
    const exe = binary   // the exe the harness launches; reg data is compared case-insensitively
    await check('ASSOC-1', 'assoc', 'HKCU .md / .markdown / .txt default values are the namespaced ProgIDs NotepadFlux.Markdown / NotepadFlux.Markdown / NotepadFlux.Text', async () => {
        eq(regDefault('.md'), 'NotepadFlux.Markdown', 'HKCU\\Software\\Classes\\.md')
        eq(regDefault('.markdown'), 'NotepadFlux.Markdown', 'HKCU\\Software\\Classes\\.markdown')
        eq(regDefault('.txt'), 'NotepadFlux.Text', 'HKCU\\Software\\Classes\\.txt')
    })
    await check('ASSOC-2', 'assoc', 'each ProgID\'s shell\\open\\command default is exactly "<installed exe>" "%1" (exe path quoted)', async () => {
        for (const id of ['NotepadFlux.Markdown', 'NotepadFlux.Text']) {
            const cmd = regDefault(id + '\\shell\\open\\command')
            assert(sameExe(cmd, exe), id + ' open command is ' + JSON.stringify(cmd) + ', expected ' + JSON.stringify('"' + exe + '" "%1"'))
        }
    })
    await check('ASSOC-3', 'assoc', 'no generic HKCU Markdown / Text class still opens our exe (old classes removed or never written; another app\'s class is not our concern)', async () => {
        for (const id of ['Markdown', 'Text']) {
            const cmd = regDefault(id + '\\shell\\open\\command')
            assert(cmd === null || !cmd.toLowerCase().includes(basename(binary).toLowerCase()), 'HKCU\\Software\\Classes\\' + id + '\\shell\\open\\command still ours: ' + cmd)
        }
    })
    await check('ASSOC-4', 'assoc', 'opening a .md through the registered association (cmd /c start, no explorer) forwards the file to the running app and shows it in a tab', async () => {
        // Needs the ASSOC-1/2 registration and no user-chosen default app for .md (HKCU ...\FileExts\.md\UserChoice) on the VM.
        // The started process inherits NOTEPAD_FLUX_USER_DATA from this one, so it hits the first instance's single-instance lock and exits.
        const Ua = tmp('nf-as-u-'), Wa = tmp('nf-as-w-'); cleanup.push(Ua, Wa)
        const f = join(Wa, 'assoc open.md'); writeFileSync(f, 'ASSOC OPEN BODY\n')
        const { app, win } = await L(Ua)
        try {
            execFileSync('cmd', ['/c', 'start', '', f], { stdio: 'ignore', env: { ...process.env, NOTEPAD_FLUX_USER_DATA: Ua } })
            await waitFor(async () => (await ui.tabsInfo(win)).some(t => t.title === 'assoc open.md'), { what: 'tab for the file opened via the association', timeout: 20000 })
            assert((await ui.editorText(win)).includes('ASSOC OPEN BODY'), 'association-opened file content not shown')
            eq((await ui.mainWindows(app)).filter(w => /index\.html/.test(w.url)).length, 1, 'window count')
        } finally { await app.close().catch(() => {}) }
    })
} catch (e) { await scenarioCrashed('assoc', e) } finally { await reap('assoc') }

// ---------------------------------------------------------------- scenario: keyboard shortcuts (B9)
// Real key presses prove the wiring; the Hebrew layout cannot be switched here, so a KeyboardEvent {key:'ד', code:'KeyS', ctrlKey} is
// dispatched from the focused element (it bubbles to the window listener) -- the bug is in that handler, not in the OS layout.
if (want('keys')) try {
    const Uk = tmp('nf-k-u-'), Wk = tmp('nf-k-w-'); cleanup.push(Uk, Wk)
    const { app, win } = await L(Uk)
    const errs0 = pageErrors.length
    const nTabs = async () => (await ui.tabsInfo(win)).length
    const activeIdx = async () => (await ui.tabsInfo(win)).findIndex(t => t.active)
    const fire = (init) => win.evaluate((i) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...i })), init)
    const DATE = /\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}:\d{2} (AM|PM)/
    await ui.focusEditor(win)

    await check('KEYS-1', 'keys', 'Ctrl+N opens a tab, Ctrl+W closes the active one, Ctrl+Tab / Ctrl+Shift+Tab switch next / previous (real key presses)', async () => {
        const n0 = await nTabs()
        await win.keyboard.press('Control+n'); await waitFor(async () => (await nTabs()) === n0 + 1, { what: 'Ctrl+N new tab' })
        await win.keyboard.press('Control+n'); await waitFor(async () => (await nTabs()) === n0 + 2, { what: 'second Ctrl+N tab' })
        eq(await activeIdx(), n0 + 1, 'new tab is active')
        await win.keyboard.press('Control+Shift+Tab'); await waitFor(async () => (await activeIdx()) === n0, { what: 'Ctrl+Shift+Tab previous' })
        await win.keyboard.press('Control+Tab'); await waitFor(async () => (await activeIdx()) === n0 + 1, { what: 'Ctrl+Tab next' })
        await win.keyboard.press('Control+w'); await waitFor(async () => (await nTabs()) === n0 + 1, { what: 'Ctrl+W closes a tab' })
        eq(await nTabs(), n0 + 1, 'tab count after Ctrl+W')
    })

    await check('KEYS-2', 'keys', 'Ctrl+S on an unsaved tab opens Save As (dialog stubbed) and writes the file; Ctrl+Shift+S also opens Save As', async () => {
        const dst = join(Wk, 'keys-save.md'), dst2 = join(Wk, 'keys-saveas.md')
        await win.keyboard.press('Control+n'); await sleep(300); await ui.typeAtEnd(win, 'KEYS-SAVE')
        await ui.stubSave(app, dst)
        await win.keyboard.press('Control+s')
        await waitFor(() => existsSync(dst) && readFileSync(dst, 'utf8') === 'KEYS-SAVE', { what: 'Ctrl+S wrote the file' })
        eq(await ui.saveCalls(app), 1, 'Save As dialogs after Ctrl+S')
        await ui.stubSave(app, dst2)
        await win.keyboard.press('Control+Shift+S')
        await waitFor(() => existsSync(dst2), { what: 'Ctrl+Shift+S wrote the file' })
        eq(await ui.saveCalls(app), 1, 'Save As dialogs after Ctrl+Shift+S')
    })

    await check('KEYS-3', 'keys', 'Ctrl+O (dialog stubbed) opens a file; Ctrl+F shows Find, Ctrl+H shows Replace, Ctrl+G shows Go to Line', async () => {
        const f = join(Wk, 'keys-open.md'); writeFileSync(f, 'KEYS-OPEN-BODY\nline two\nline three\n')
        await ui.openViaDialog(app, win, f)
        await waitFor(async () => (await ui.activeTitle(win)) === 'keys-open.md', { what: 'Ctrl+O opened the file' })
        await ui.focusEditor(win); await win.keyboard.press('Control+f')
        await win.locator('input[placeholder="Find"]').waitFor({ timeout: 5000 })
        assert((await win.locator('input[placeholder="Replace"]').count()) === 0, 'Replace field shown by Ctrl+F')
        await win.keyboard.press('Escape'); await waitFor(async () => (await win.locator('input[placeholder="Find"]').count()) === 0, { what: 'find bar closed' })
        await ui.focusEditor(win); await win.keyboard.press('Control+h')
        await win.locator('input[placeholder="Replace"]').waitFor({ timeout: 5000 })
        await win.keyboard.press('Escape'); await waitFor(async () => (await win.locator('input[placeholder="Find"]').count()) === 0, { what: 'replace bar closed' })
        await ui.focusEditor(win); await win.keyboard.press('Control+g')
        await win.locator('input[type=number]').fill('2'); await win.keyboard.press('Enter')
        await waitFor(async () => (await win.locator('input[type=number]').count()) === 0, { what: 'Go to Line dialog closed' })
    })

    await check('KEYS-4', 'keys', 'Ctrl+P calls window.print (stubbed); F5 inserts the date/time at the caret', async () => {
        await win.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++ } })
        await ui.focusEditor(win); await win.keyboard.press('Control+p')
        await waitFor(async () => (await win.evaluate(() => window.__printed)) >= 1, { what: 'window.print called' })
        assert(!DATE.test(await ui.editorText(win)), 'date already present before F5')
        await win.keyboard.press('F5')
        await waitFor(async () => DATE.test(await ui.editorText(win)), { what: 'F5 inserted the date/time' })
    })

    await check('KEYS-5', 'keys', 'Hebrew layout (simulated KeyboardEvent key "ד", code KeyS): Ctrl+S on an unsaved tab opens Save As and saves (B9); Hebrew Ctrl+N opens a tab, Ctrl+F shows Find', async () => {
        const dst = join(Wk, 'keys-hebrew.md')
        await win.keyboard.press('Control+n'); await sleep(300); await ui.typeAtEnd(win, 'KEYS-HEBREW')
        await ui.stubSave(app, dst)
        await fire({ key: 'ד', code: 'KeyS', ctrlKey: true })
        await waitFor(() => existsSync(dst) && readFileSync(dst, 'utf8') === 'KEYS-HEBREW', { what: 'Hebrew Ctrl+S wrote the file' })
        eq(await ui.saveCalls(app), 1, 'Save As dialogs')
        const n0 = await nTabs()
        await fire({ key: 'מ', code: 'KeyN', ctrlKey: true })
        await waitFor(async () => (await nTabs()) === n0 + 1, { what: 'Hebrew Ctrl+N new tab' })
        await ui.focusEditor(win); await fire({ key: 'כ', code: 'KeyF', ctrlKey: true })
        await win.locator('input[placeholder="Find"]').waitFor({ timeout: 5000 })
        await win.keyboard.press('Escape')
        // Caps Lock: key is uppercase
        const n1 = await nTabs(); await ui.focusEditor(win); await fire({ key: 'N', code: 'KeyN', ctrlKey: true })
        await waitFor(async () => (await nTabs()) === n1 + 1, { what: 'Caps Lock Ctrl+N new tab' })
    })

    await check('KEYS-6', 'keys', 'AltGr (Ctrl+Alt) and Meta combos fire no app shortcut; Ctrl+N held (repeat) opens only the first tab', async () => {
        await ui.focusEditor(win)
        const n0 = await nTabs(); await ui.stubSave(app, join(Wk, 'never.md'))
        await fire({ key: 'n', code: 'KeyN', ctrlKey: true, altKey: true })
        await fire({ key: 's', code: 'KeyS', ctrlKey: true, altKey: true })
        await fire({ key: 'n', code: 'KeyN', ctrlKey: true, metaKey: true })
        await fire({ key: 'w', code: 'KeyW', ctrlKey: true, altKey: true })
        await sleep(500)
        eq(await nTabs(), n0, 'tab count after AltGr/Meta combos'); eq(await ui.saveCalls(app), 0, 'save dialog after AltGr+S'); assert(!existsSync(join(Wk, 'never.md')), 'file written')
        await fire({ key: 'n', code: 'KeyN', ctrlKey: true })
        for (let i = 0; i < 5; i++) await fire({ key: 'n', code: 'KeyN', ctrlKey: true, repeat: true })
        await sleep(500)
        eq(await nTabs(), n0 + 1, 'tab count after one press + 5 repeats')
        for (let i = 0; i < 5; i++) await fire({ key: 'w', code: 'KeyW', ctrlKey: true, repeat: true })
        await sleep(500)
        eq(await nTabs(), n0 + 1, 'tab count after 5 Ctrl+W repeats')
    })

    await check('KEYS-7', 'keys', 'Ctrl+Shift+N (real press) opens a second app window and does not add a tab', async () => {
        const n0 = await nTabs()
        await ui.focusEditor(win)
        const wp = app.waitForEvent('window', { timeout: 15000 })
        await win.keyboard.press('Control+Shift+N')
        const w2 = await wp; await w2.waitForLoadState('domcontentloaded')
        const own = (await ui.mainWindows(app)).filter(w => /index\.html/.test(w.url)); eq(own.length, 2, 'app windows after Ctrl+Shift+N')
        eq(await nTabs(), n0, 'first window tab count')
    })

    await check('KEYS-8', 'keys', 'no page errors during the scenario', async () => {
        assert(pageErrors.length === errs0, 'page errors: ' + pageErrors.slice(errs0).join(' | '))
    })
    await app.close().catch(() => {})
} catch (e) { await scenarioCrashed('keys', e) } finally { await reap('keys') }

// ---------------------------------------------------------------- done
for (const d of cleanup) try { rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ }
writeResults(join(here, '../../Docs/internal/e2e/results-windows.json'), target, { binary, sandbox: sandboxNote, at: new Date().toISOString(), smoke: flag('smoke') }, { merge: only.length > 0 })
console.log('\n' + JSON.stringify({ ...tally(), ...(launchStats.retries ? { launchRetries: launchStats.retries } : {}), ...(launchStats.absorbed ? { launchAbsorbed: launchStats.absorbed } : {}) }), 'pageErrors:', pageErrors.length, pageErrors.slice(0, 3))
process.exit(results.some(r => r.result === 'fail') ? 1 : 0)
