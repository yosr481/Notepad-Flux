import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, act, waitFor } from '@testing-library/react';
import { SessionProvider, useSession } from '../SessionContext';
import { storage } from '../../services/storage';
import { createFakeLockManager } from '../../test/fakeLocks';

vi.mock('../../utils/fileSystem', async (importOriginal) => {
    const actual = await importOriginal();
    return { ...actual, fileSystem: { ...actual.fileSystem, fileExists: vi.fn(async () => null) } };
});
vi.mock('../../services/storage', () => ({
    storage: {
        loadSession: vi.fn(async () => ({ tabs: [] })),
        saveTab: vi.fn(), saveMetadata: vi.fn(), saveSnapshot: vi.fn(async () => {}),
        getSchemaVersion: vi.fn(async () => 1), deleteTab: vi.fn(), clearSession: vi.fn(),
    },
}));

// File > Recent entries added while storage.loadSession() is still pending ("early" entries) must survive
// the load: merged newest-first ahead of the disk list, deduped by path, capped at 20. Before the fix the
// disk list replaced them (a file opened in the first seconds of a launch vanished from Recent).
const LOCK = 'notepad-flux-primary';
const entry = (n) => ({ filePath: `/p/${n}`, fileName: n, fileHandle: `/p/${n}` });
const names = (list) => list.map(f => f.fileName);
const diskTab = { id: 'disk-a', title: 'D', content: 'on disk', isDirty: false, filePath: null, fileHandle: null };
const session = (recent, tabs = [diskTab]) => ({ tabs, activeTabId: tabs[0]?.id ?? null, recentFiles: recent, settings: {} });

function mountWithPendingLoad() {
    let resolveLoad;
    storage.loadSession.mockImplementation(() => new Promise(r => { resolveLoad = r; }));
    const api = {};
    function Probe() { Object.assign(api, useSession()); return null; }
    render(<SessionProvider><Probe /></SessionProvider>);
    return { api, finish: async (s) => { await act(async () => { resolveLoad(s); }); } };
}
const addEarly = (api, ...ns) => act(() => { for (const n of ns) api.addRecentFile(`/p/${n}`, n, `/p/${n}`); });

describe('SessionContext: Recent entries added before the session load finishes', () => {
    beforeEach(() => {
        Object.defineProperty(navigator, 'locks', { configurable: true, writable: true, value: createFakeLockManager() });
        vi.clearAllMocks();
    });
    afterEach(() => { delete navigator.locks; delete window.electronAPI; storage.loadSession.mockImplementation(async () => ({ tabs: [] })); });

    it('an early entry stays first, ahead of the disk list (session WITH saved tabs)', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'early.md');
        await finish(session([entry('old1.md'), entry('old2.md')]));
        await waitFor(() => expect(api.tabs.map(t => t.id)).toContain('disk-a'));
        expect(names(api.recentFiles)).toEqual(['early.md', 'old1.md', 'old2.md']);
        expect(api.recentFiles[0]).toEqual(entry('early.md'));              // path, name and handle kept
    });

    it('an early entry stays first when the saved session has NO tabs', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'early.md');
        await finish(session([entry('old1.md')], []));
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await waitFor(() => expect(names(api.recentFiles)).toEqual(['early.md', 'old1.md']));
    });

    it('an early entry on an empty disk list is kept (first launch ever)', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'early.md');
        await finish(session([], []));
        await waitFor(() => expect(api.isSessionLoaded).toBe(true));
        expect(names(api.recentFiles)).toEqual(['early.md']);
    });

    it('several early adds keep their order, newest first, ahead of disk', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'e1.md', 'e2.md', 'e3.md');
        await finish(session([entry('old1.md')]));
        await waitFor(() => expect(api.isSessionLoaded).toBe(true));
        expect(names(api.recentFiles)).toEqual(['e3.md', 'e2.md', 'e1.md', 'old1.md']);
    });

    it('an early entry that is also on disk appears once, at the front, with the early copy', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'dup.md');
        const diskDup = { ...entry('dup.md'), fileHandle: 'STALE-DISK-HANDLE' };
        await finish(session([entry('a.md'), diskDup, entry('b.md')]));
        await waitFor(() => expect(api.isSessionLoaded).toBe(true));
        expect(names(api.recentFiles)).toEqual(['dup.md', 'a.md', 'b.md']);
        expect(api.recentFiles[0].fileHandle).toBe('/p/dup.md');
    });

    it('re-adding the same early file twice keeps one copy', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'x.md', 'y.md', 'x.md');
        await finish(session([]));
        await waitFor(() => expect(api.isSessionLoaded).toBe(true));
        expect(names(api.recentFiles)).toEqual(['x.md', 'y.md']);
    });

    it('more than 20 combined: capped at 20, the oldest disk entries fall off, early ones all stay', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'e1.md', 'e2.md', 'e3.md');
        const disk = Array.from({ length: 20 }, (_, i) => entry(`d${i}.md`));
        await finish(session(disk));
        await waitFor(() => expect(api.isSessionLoaded).toBe(true));
        expect(api.recentFiles).toHaveLength(20);
        expect(names(api.recentFiles).slice(0, 4)).toEqual(['e3.md', 'e2.md', 'e1.md', 'd0.md']);
        expect(names(api.recentFiles).at(-1)).toBe('d16.md');
    });

    it('no early entry: the disk list is adopted unchanged', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await finish(session([entry('a.md'), entry('b.md')]));
        await waitFor(() => expect(names(api.recentFiles)).toEqual(['a.md', 'b.md']));
    });

    it('an entry added AFTER the load still goes first (unchanged behaviour)', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await finish(session([entry('a.md')]));
        await waitFor(() => expect(api.isSessionLoaded).toBe(true));
        await addEarly(api, 'late.md');
        expect(names(api.recentFiles)).toEqual(['late.md', 'a.md']);
    });

    it('keyUnavailable: early entries stay, the (empty) disk list is not applied, and no snapshot or tab row is written', async () => {
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'early.md');
        await finish({ tabs: [], activeTabId: null, recentFiles: [], settings: null, keyUnavailable: true });
        await waitFor(() => expect(api.restoreWarning).toBeTruthy());
        expect(names(api.recentFiles)).toEqual(['early.md']);
        expect(storage.saveSnapshot).not.toHaveBeenCalled();
        expect(storage.saveTab).not.toHaveBeenCalled(); expect(storage.deleteTab).not.toHaveBeenCalled();
    });

    it('promotion of a second window: its early entries are merged ahead of the disk list, in state AND in the snapshot written on promotion', async () => {
        storage.loadSession.mockResolvedValue(session([entry('disk1.md'), entry('disk2.md')], [{ ...diskTab, id: 'p-1' }]));
        const apiA = {}, apiB = {};
        const PA = () => { Object.assign(apiA, useSession()); return null; };
        const PB = () => { Object.assign(apiB, useSession()); return null; };
        render(<><SessionProvider><PA /></SessionProvider><SessionProvider><PB /></SessionProvider></>);
        await waitFor(() => expect(navigator.locks.__queueLength(LOCK)).toBe(1));
        act(() => {
            apiB.createTab({ title: 'second.md', content: 'S', filePath: '/p/second.md', fileHandle: '/p/second.md' });   // so the promotion writes a snapshot
            apiB.addRecentFile('/p/second.md', 'second.md', '/p/second.md'); apiB.addRecentFile('/p/disk2.md', 'disk2.md', '/p/disk2.md');
        });
        await act(async () => { navigator.locks.__release(LOCK); });
        await waitFor(() => expect(apiB.isPrimaryWindow).toBe(true));
        await waitFor(() => expect(storage.saveSnapshot).toHaveBeenCalled());
        const want = ['disk2.md', 'second.md', 'disk1.md'];                 // newest early first, disk duplicate collapsed
        expect(names(apiB.recentFiles)).toEqual(want);
        expect(names(storage.saveSnapshot.mock.calls.at(-1)[0].metadata.recentFiles)).toEqual(want);
    });

    it('quit right after the load: the close flush writes the merged list, not the disk list', async () => {
        let closeCb;
        window.electronAPI = { onCloseRequested: vi.fn((cb) => { closeCb = cb; return () => {}; }) };
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'early.md');
        await finish(session([entry('old1.md')]));
        await waitFor(() => expect(api.isSessionLoaded).toBe(true));
        await act(async () => { await closeCb(); });
        const snap = storage.saveSnapshot.mock.calls.at(-1)[0];
        expect(names(snap.metadata.recentFiles)).toEqual(['early.md', 'old1.md']);
    });

    it('quit while the load is still pending: the close waits for the load and then writes the merged list', async () => {
        let closeCb;
        window.electronAPI = { onCloseRequested: vi.fn((cb) => { closeCb = cb; return () => {}; }) };
        const { api, finish } = mountWithPendingLoad();
        await waitFor(() => expect(storage.loadSession).toHaveBeenCalled());
        await addEarly(api, 'early.md');
        let closed = false; const closing = closeCb().then(() => { closed = true; });
        await act(async () => { await new Promise(r => setTimeout(r, 30)); });
        expect(closed).toBe(false);
        await finish(session([entry('old1.md')]));
        await act(async () => { await Promise.race([closing, new Promise(r => setTimeout(r, 2000))]); });
        expect(closed).toBe(true);
        expect(names(storage.saveSnapshot.mock.calls.at(-1)[0].metadata.recentFiles)).toEqual(['early.md', 'old1.md']);
    });
});
