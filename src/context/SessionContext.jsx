import React, { createContext, useContext, useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { storage } from '../services/storage';
import { fileSystem } from '../utils/fileSystem';
import { titleFromContent } from '../utils/tabTitle';
import { detectEol, detectCharset } from '../utils/eol';

const SettingsContext = createContext();
const TabStateContext = createContext();
const ActionsContext = createContext();


const KEY_UNAVAILABLE_WARNING = "The system keyring is locked, so saved tabs can't be opened. They are safe on disk. Unlock the keyring and restart Notepad Flux; until then, changes are kept only if you save them as files.";

// Put an entry first in a Recent list: drop its older copy, cap at 20.
const withRecent = (list, entry) => [entry, ...list.filter(f => f.filePath !== entry.filePath)].slice(0, 20);

// Same-file key for a tab's path handle. Windows paths are case-insensitive and take
// either slash; elsewhere the path must match exactly. null for no handle / web handles.
const fileKey = (h) => {
    if (typeof h !== 'string' || !h) return null;
    return typeof window !== 'undefined' && window.electronAPI?.platform === 'win32'
        ? h.replace(/\//g, '\\').toLowerCase()
        : h;
};

export const useSettings = () => {
    const context = useContext(SettingsContext);
    if (!context) {
        throw new Error('useSettings must be used within a SessionProvider');
    }
    return context;
};

export const useTabState = () => {
    const context = useContext(TabStateContext);
    if (!context) {
        throw new Error('useTabState must be used within a SessionProvider');
    }
    return context;
};

export const useSessionActions = () => {
    const context = useContext(ActionsContext);
    if (!context) {
        throw new Error('useSessionActions must be used within a SessionProvider');
    }
    return context;
};

export const useSession = () => {
    const settings = useContext(SettingsContext);
    const tabState = useContext(TabStateContext);
    const actions = useContext(ActionsContext);

    if (!settings || !tabState || !actions) {
        throw new Error('useSession must be used within a SessionProvider');
    }

    return useMemo(() => ({ ...settings, ...tabState, ...actions }), [settings, tabState, actions]);
};

export const SessionProvider = ({ children }) => {
    const [tabs, setTabs] = useState([
        { id: 'tab-1', title: 'Untitled', isDirty: false, content: '', filePath: null, fileHandle: null }
    ]);
    const [activeTabId, setActiveTabId] = useState('tab-1');
    const [recentFiles, setRecentFiles] = useState([]);
    const [isPrimaryWindow, setIsPrimaryWindow] = useState(false);
    const [isSessionLoaded, setIsSessionLoaded] = useState(false);
    // The gate of the last finished load. A new gate object per load, so the effect runs
    // even when React batches a promotion's isSessionLoaded false->true into one render.
    const [loadedGate, setLoadedGate] = useState(null);
    const [settings, setSettings] = useState({
        theme: 'system',
        sessionWarnTabs: 30,
        sessionWarnSize: 80,
    });
    const [restoreWarning, setRestoreWarning] = useState(null);
    // True while a window close waits on a slow session save (shown as "Saving your tabs").
    const [savingOnClose, setSavingOnClose] = useState(false);

    const nextTabId = useRef(2);
    const saveTimers = useRef(new Map());
    // Resolves once a session load (first load or a promotion merge) has finished and
    // rendered, so a close requested mid-load can wait for it and then save.
    const loadGate = useRef(null);
    const armLoadGate = () => {
        const gate = { done: false };
        gate.promise = new Promise(r => { gate.resolve = () => { gate.done = true; r(); }; });
        loadGate.current = gate;
    };
    if (!loadGate.current) armLoadGate();
    const markLoaded = () => {
        setIsSessionLoaded(true);
        setLoadedGate(loadGate.current);
    };
    const metadataTimer = useRef(null);
    const currentTabsRef = useRef(tabs);
    const currentActiveTabIdRef = useRef(activeTabId);
    const currentRecentFilesRef = useRef(recentFiles);
    const currentSettingsRef = useRef(settings);

    // Keep refs in sync with state (render body, no effect needed)
    currentTabsRef.current = tabs;
    currentActiveTabIdRef.current = activeTabId;
    currentRecentFilesRef.current = recentFiles;
    currentSettingsRef.current = settings;

    const generateTitle = titleFromContent;

    const saveTabDebounced = useCallback((tab) => {
        if (!isPrimaryWindow || !isSessionLoaded) return;

        if (saveTimers.current.has(tab.id)) {
            clearTimeout(saveTimers.current.get(tab.id));
        }

        const timer = setTimeout(() => {
            storage.saveTab(tab);
            saveTimers.current.delete(tab.id);
        }, 1000);

        saveTimers.current.set(tab.id, timer);
    }, [isPrimaryWindow, isSessionLoaded]);

    const saveMetadataDebounced = useCallback((data) => {
        if (!isPrimaryWindow || !isSessionLoaded) return;

        if (metadataTimer.current) {
            clearTimeout(metadataTimer.current);
        }

        metadataTimer.current = setTimeout(() => {
            storage.saveMetadata(data);
            metadataTimer.current = null;
        }, 400);
    }, [isPrimaryWindow, isSessionLoaded]);

    useEffect(() => {
        if (!navigator.locks) {
            console.warn('Web Locks API not supported. Session persistence disabled.');
            markLoaded();
            return;
        }

        const abortController = new AbortController();
        let timeoutId;

        // Extract adoptSessionMeta for use in both loadAndSetupSession and onPromoted
        const adoptSessionMeta = (diskSession) => {
            const diskTabs = diskSession.tabs || [];

            if (diskSession.keyUnavailable) {
                setRestoreWarning(KEY_UNAVAILABLE_WARNING);
                return null;
            }

            // Calculate restoreWarning: count tabs with _decryptFailed
            const failedCount = diskTabs.filter(t => t._decryptFailed).length;
            if (failedCount > 0) {
                const s = failedCount > 1 ? 's' : '';
                setRestoreWarning(`${failedCount} tab${s} couldn't be restored (decryption failed)`);
            } else {
                setRestoreWarning(null);
            }

            // Update nextTabId based on disk tabs
            const maxId = diskTabs.reduce((max, t) => {
                const num = parseInt(t.id.replace('tab-', ''));
                return !isNaN(num) && num > max ? num : max;
            }, 1);
            // Never move backwards: a tab opened before this load finished already took an id,
            // and handing that id out again puts two tabs under one id (typing lands in the wrong file).
            nextTabId.current = Math.max(nextTabId.current, maxId + 1);

            // Adopt metadata from disk
            if (diskSession.activeTabId) {
                setActiveTabId(diskSession.activeTabId);
            }
            // Entries added before this load finished (state starts empty, so all of it is early) stay
            // newest-first ahead of the disk ones, deduped and capped like addRecentFile.
            const mergeRecent = (early) => [...early].reverse().reduce(withRecent, diskSession.recentFiles || []);
            setRecentFiles(mergeRecent);
            if (diskSession.settings) {
                setSettings(prev => ({ ...prev, ...diskSession.settings }));
            }

            return mergeRecent(currentRecentFilesRef.current);
        };

        const loadAndSetupSession = async (diskSession) => {
            if (diskSession.tabs && diskSession.tabs.length > 0) {
                let loadedTabs = diskSession.tabs;

                if (diskSession.tabOrder && diskSession.tabOrder.length > 0) {
                    const orderMap = new Map(diskSession.tabOrder.map((id, index) => [id, index]));
                    loadedTabs.sort((a, b) => {
                        const indexA = orderMap.has(a.id) ? orderMap.get(a.id) : 9999;
                        const indexB = orderMap.has(b.id) ? orderMap.get(b.id) : 9999;
                        return indexA - indexB;
                    });
                }

                // Migrate missing eol/charset fields
                loadedTabs = loadedTabs.map(t => ({
                    ...t,
                    eol: t.eol ?? detectEol(t.content),
                    charset: t.charset ?? detectCharset(t.content)
                }));

                adoptSessionMeta(diskSession); // also bumps nextTabId past every disk id

                // Tabs the user opened or typed into before this load finished must survive it.
                // The untouched default (pristine) tab is dropped: the disk session replaces it.
                const early = currentTabsRef.current.filter(t =>
                    !(t.content === '' && t.isDirty !== true && t.filePath == null && t.fileHandle == null));
                // Same policy as onPromoted: tabs already live in this window keep their ids (their editor,
                // cached views and any keystroke already in flight point at them); a restored tab whose id
                // clashes gets a fresh one. Checked against ALL current ids, the dropped pristine tab too,
                // so a late update aimed at it finds no tab instead of a restored one.
                const liveIds = new Set(currentTabsRef.current.map(t => t.id));
                const renamed = new Map();
                if (early.length > 0) {
                    loadedTabs = loadedTabs.map(t => {
                        if (!liveIds.has(t.id)) return t;
                        const id = `tab-${nextTabId.current++}`;
                        renamed.set(t.id, id);
                        return { ...t, id };
                    });
                }

                setTabs([...loadedTabs, ...early]);

                if (early.length > 0) {
                    const active = early.find(t => t.id === currentActiveTabIdRef.current) ?? early[early.length - 1];
                    setActiveTabId(active.id);
                    // Not on disk yet: persist them (and the restored tabs that got a new id) so a quit right
                    // after launch doesn't lose them. The early tab's row overwrites the restored row of the same
                    // id; restored rows left without an owner are deleted after the snapshot lands.
                    const earlyIds = new Set(early.map(t => t.id));
                    const newIds = new Set(renamed.values());
                    storage.saveSnapshot({
                        tabs: [...loadedTabs.filter(t => newIds.has(t.id)), ...early],
                        metadata: { activeTabId: active.id, tabOrder: [...loadedTabs, ...early].map(t => t.id) }
                    }).then(() => Promise.all([...renamed.keys()].filter(id => !earlyIds.has(id)).map(id => storage.deleteTab(id))))
                        .catch(e => console.error('Failed to persist tabs opened during load:', e));
                }
                return;
            }

            adoptSessionMeta(diskSession);
        };

        const initSession = async (lock) => {
            if (lock) {
                // Primary window: load from disk
                setIsPrimaryWindow(true);
                try {
                    const session = await storage.loadSession();
                    await loadAndSetupSession(session);
                } catch (err) {
                    console.error('Failed to load session:', err);
                } finally {
                    markLoaded();
                }

                await new Promise((resolve) => {
                    if (abortController.signal.aborted) { resolve(); return; }
                    abortController.signal.addEventListener('abort', () => resolve(), { once: true });
                });
            } else {
                // Secondary window: load settings only, then queue for promotion
                setIsPrimaryWindow(false);
                try {
                    const session = await storage.loadSession();
                    if (session.settings) {
                        setSettings(prev => ({ ...prev, ...session.settings }));
                    }
                } catch (err) {
                    console.warn('Secondary window failed to load settings:', err);
                }
                markLoaded();

                // Queue for promotion: when primary dies, this will be called with the lock
                navigator.locks.request('notepad-flux-primary', { signal: abortController.signal }, onPromoted).catch(() => {});
            }
        };

        const onPromoted = async (_lock) => {
            // Called when this secondary window is promoted to primary
            // Arm a fresh gate now: a close requested before the next render must wait for the
            // merge. Always fresh, so a still-pending resolve of the previous load can't open it.
            armLoadGate();
            // Gate the promotion window with isSessionLoaded = false to prevent saveTabDebounced
            // from writing pristine state while we're merging
            setIsSessionLoaded(false);

            // Clear any pending debounced saves
            for (const t of saveTimers.current.values()) clearTimeout(t);
            saveTimers.current.clear();

            setIsPrimaryWindow(true);
            try {
                // Reload the on-disk session as the base. Migrate missing eol/charset
                // fields, same as loadAndSetupSession, so a promoted window's disk
                // tabs don't reach StatusBar/persistTab without them.
                const diskSession = await storage.loadSession();
                const diskTabs = (diskSession.tabs || []).map(t => ({
                    ...t,
                    eol: t.eol ?? detectEol(t.content),
                    charset: t.charset ?? detectCharset(t.content)
                }));
                // Sort by the persisted order before any id changes below.
                if (diskSession.tabOrder && diskSession.tabOrder.length > 0) {
                    const orderMap = new Map(diskSession.tabOrder.map((id, index) => [id, index]));
                    diskTabs.sort((a, b) => (orderMap.get(a.id) ?? 9999) - (orderMap.get(b.id) ?? 9999));
                }

                // This window's own tabs were never persisted (a secondary does not save), so a
                // local tab sharing an id with a disk tab is a different tab, never the same one.
                // Keep every non-pristine local tab; the untouched default tab is dropped.
                const localTabs = currentTabsRef.current.filter(t =>
                    !(t.content === '' && t.isDirty !== true && t.filePath == null && t.fileHandle == null));

                const mergedRecent = adoptSessionMeta(diskSession); // bumps nextTabId past every disk id (local ids are already below it)

                // On a collision the DISK tab takes a fresh id, not the local one: this window's
                // editor, its cached views and any keystroke already in flight all refer to the local
                // ids, so those must not change hands. The disk tab's old row is overwritten by the
                // local tab of the same id in the snapshot below, or deleted after it when only the
                // dropped pristine tab had that id.
                // Checked against ALL local ids, the dropped pristine tab too: a key typed into it
                // before this render commits then hits no tab instead of a persisted one.
                const localIds = new Set(currentTabsRef.current.map(t => t.id));
                const diskIdMap = new Map();
                const keptDisk = diskTabs.map(t => {
                    if (!localIds.has(t.id)) return t;
                    const id = `tab-${nextTabId.current++}`;
                    diskIdMap.set(t.id, id);
                    return { ...t, id };
                });
                const mergedTabs = [...keptDisk, ...localTabs];

                if (mergedTabs.length > 0) {
                    setTabs(mergedTabs);
                    // Stay on the tab the user was in; else the persisted active tab.
                    const diskActive = diskIdMap.get(diskSession.activeTabId) ?? diskSession.activeTabId;
                    const activeId = [currentActiveTabIdRef.current, diskActive].find(id => mergedTabs.some(t => t.id === id)) ?? mergedTabs[0].id;
                    setActiveTabId(activeId);

                    // Persist merged session atomically via saveSnapshot
                    await storage.saveSnapshot({
                        tabs: mergedTabs,
                        metadata: {
                            activeTabId: activeId,
                            recentFiles: mergedRecent ?? (diskSession.recentFiles || []),
                            settings: diskSession.settings || {},
                            tabOrder: mergedTabs.map(t => t.id)
                        }
                    });
                    // A disk id that only the dropped pristine tab collided with is used by no tab
                    // now. Its old row must go, or that tab comes back twice on the next launch.
                    // After the snapshot, so a crash in between leaves an extra row, never a lost tab.
                    const liveIds = new Set(mergedTabs.map(t => t.id));
                    await Promise.all([...diskIdMap.keys()].filter(id => !liveIds.has(id)).map(id => storage.deleteTab(id)));
                }
            } catch (err) {
                console.error('Failed to promote to primary window:', err);
            } finally {
                markLoaded();
            }

            // Hold the lock until this window unloads
            await new Promise((resolve) => {
                if (abortController.signal.aborted) { resolve(); return; }
                abortController.signal.addEventListener('abort', () => resolve(), { once: true });
            });
        };

        // Add a small delay to allow cleanup of previous effect (Strict Mode) to release lock
        timeoutId = setTimeout(() => {
            navigator.locks.request('notepad-flux-primary', { ifAvailable: true }, initSession);
        }, 100);

        return () => {
            clearTimeout(timeoutId);
            abortController.abort();
        };
    }, []);

    // Save metadata when relevant state changes (debounced to avoid churn)
    useEffect(() => {
        saveMetadataDebounced({ activeTabId, recentFiles, settings });
    }, [activeTabId, recentFiles, settings, saveMetadataDebounced]);

    // Check for missing files after session load (TASK 9 / QA finding 12)
    useEffect(() => {
        if (!isSessionLoaded || !isPrimaryWindow) return;

        const cancelled = { flag: false };

        (async () => {
            for (const tab of currentTabsRef.current) {
                // Electron keeps the absolute path in fileHandle (filePath is the
                // display name); a string filePath with a separator is the fallback.
                const diskPath = typeof tab.fileHandle === 'string' ? tab.fileHandle : tab.filePath;
                if (typeof diskPath === 'string' && (diskPath.includes('/') || diskPath.includes('\\'))) {
                    const exists = await fileSystem.fileExists(diskPath);
                    if (!cancelled.flag && exists !== null) {
                        const targetFileMissing = exists === false;
                        const currentFileMissing = !!tab.fileMissing;
                        if (targetFileMissing !== currentFileMissing) {
                            setTabs(prev => prev.map(x =>
                                x.id === tab.id ? { ...x, fileMissing: targetFileMissing } : x
                            ));
                        }
                    }
                }
            }
        })();

        return () => {
            cancelled.flag = true;
        };
    }, [isSessionLoaded, isPrimaryWindow]);

    const createTab = useCallback((initialData = {}) => {
        // A file that is already open: focus its tab, don't open a second copy (a dirty
        // tab keeps its unsaved text). Only path handles compare; web handles are objects.
        const key = fileKey(initialData.fileHandle);
        const open = key && currentTabsRef.current.find(t => fileKey(t.fileHandle) === key);
        if (open) {
            setActiveTabId(open.id);
            return;
        }

        const newId = `tab-${nextTabId.current}`;
        nextTabId.current += 1;
        const newTab = {
            id: newId,
            title: 'Untitled',
            isDirty: false,
            content: '',
            filePath: null,
            fileHandle: null,
            eol: 'LF',
            charset: 'UTF-8',
            fileMissing: false,
        };

        // Detect eol/charset from content if provided and non-empty
        if (typeof initialData.content === 'string' && initialData.content !== '') {
            newTab.eol = detectEol(initialData.content);
            newTab.charset = detectCharset(initialData.content);
        }

        // Spread initialData AFTER detection so explicit eol/charset wins
        Object.assign(newTab, initialData);

        setTabs(curr => [...curr, newTab]);
        // Visible to a second open in the same batch, before the next render syncs the ref.
        currentTabsRef.current = [...currentTabsRef.current, newTab];
        setActiveTabId(newId);

        if (isPrimaryWindow && isSessionLoaded) {
            storage.saveTab(newTab);
            storage.saveMetadata({
                activeTabId: newId,
                tabOrder: currentTabsRef.current.map(t => t.id)
            });
        }
    }, [isPrimaryWindow, isSessionLoaded]);

    const closeTab = useCallback((id) => {
        // Decide synchronously from the live tab list (the setTabs updater runs
        // later, so a flag mutated inside it isn't visible here). The last tab is
        // never removed (L3), so a last-tab close must not touch disk either.
        const willRemove =
            currentTabsRef.current.some(t => t.id === id) &&
            currentTabsRef.current.length > 1;

        setTabs(prev => {
            const newTabs = prev.filter(t => t.id !== id);
            if (newTabs.length === 0) return prev;
            return newTabs;
        });

        // Only touch disk when the tab was actually removed. Deleting the row for
        // a last-tab close that the UI refused would lose that tab on next launch.
        if (willRemove && isPrimaryWindow && isSessionLoaded) {
            // Cancel any pending debounced save for this tab, otherwise its 1s
            // timer fires after deleteTab and re-puts the row (phantom tab).
            const pending = saveTimers.current.get(id);
            if (pending) {
                clearTimeout(pending);
                saveTimers.current.delete(id);
            }
            storage.deleteTab(id);
        }
    }, [isPrimaryWindow, isSessionLoaded]);

    const updateTab = useCallback((id, updates) => {
        setTabs(prev => prev.map(tab => {
            if (tab.id !== id) return tab;

            let newTab = { ...tab, ...updates };

            // Auto-update title if not saved (no fileHandle) and content changed
            if (updates.content !== undefined && !newTab.fileHandle) {
                newTab.title = generateTitle(updates.content);
                if (updates.content === '') {
                    newTab.isDirty = false;
                }
            }

            // Trigger persistence
            if (isPrimaryWindow && isSessionLoaded) {
                saveTabDebounced(newTab);
            }

            return newTab;
        }));
    }, [isPrimaryWindow, isSessionLoaded, saveTabDebounced]);

    const addRecentFile = useCallback((filePath, fileName, fileHandle = null) => {
        setRecentFiles(prev => withRecent(prev, { filePath, fileName, fileHandle }));
    }, []);

    const removeRecentFile = useCallback((filePath) => {
        setRecentFiles(prev => prev.filter(f => f.filePath !== filePath));
    }, []);

    const switchTab = useCallback((direction) => {
        setTabs(currentTabs => {
            const currentIndex = currentTabs.findIndex(t => t.id === currentActiveTabIdRef.current);
            if (currentIndex === -1) return currentTabs;

            let nextIndex;
            if (direction === 'next') {
                nextIndex = (currentIndex + 1) % currentTabs.length;
            } else {
                nextIndex = (currentIndex - 1 + currentTabs.length) % currentTabs.length;
            }
            setActiveTabId(currentTabs[nextIndex].id);
            return currentTabs;
        });
    }, []);

    const reorderTabs = useCallback((activeId, overId) => {
        setTabs((items) => {
            const oldIndex = items.findIndex((item) => item.id === activeId);
            const newIndex = items.findIndex((item) => item.id === overId);

            if (oldIndex === -1 || newIndex === -1) return items;

            const newItems = [...items];
            const [movedItem] = newItems.splice(oldIndex, 1);
            newItems.splice(newIndex, 0, movedItem);

            // We should probably save the new order to storage?
            // Since we store tabs individually, the order is determined by the array.
            // But we load them via getAll which might not preserve order unless we store an index.
            // For now, let's assume getAll returns in insertion order or key order.
            // If we want strict order, we should store a 'tabsOrder' in metadata or an 'order' field in tab.
            // Let's add 'order' field to tab or just save the whole list order in metadata?
            // Saving whole list order in metadata is safer.
            // For now, let's just update the tabs.

            return newItems;
        });
    }, []);

    // Persist the tab-id order to metadata. `tabs` is a fresh array on every
    // keystroke (updateTab), but the ORDER only changes on create/close/reorder,
    // so gate the write on the id-list actually changing - otherwise every
    // keypress triggers an openDB + encrypt (IPC) + txn for an unchanged value.
    const prevTabOrderRef = useRef('');
    useEffect(() => {
        if (!isPrimaryWindow || !isSessionLoaded) return;
        const order = tabs.map(t => t.id);
        const key = order.join(',');
        if (key === prevTabOrderRef.current) return;
        prevTabOrderRef.current = key;
        storage.saveMetadata({ tabOrder: order });
    }, [tabs, isPrimaryWindow, isSessionLoaded]);

    const updateSettings = useCallback((newSettings) => {
        setSettings(prev => ({ ...prev, ...newSettings }));
    }, []);

    // Retained as public API (actionsValue) though the close path now uses
    // flushPendingSaves; callers that want an awaitable persist still use this.
    const saveSession = useCallback(async () => {
        if (!isPrimaryWindow || !isSessionLoaded) return;

        try {
            await storage.saveSnapshot({
                tabs: currentTabsRef.current,
                metadata: {
                    activeTabId: currentActiveTabIdRef.current,
                    recentFiles: currentRecentFilesRef.current,
                    settings: currentSettingsRef.current,
                    tabOrder: currentTabsRef.current.map(t => t.id)
                }
            });
        } catch (err) {
            console.error('Failed to save session:', err);
        }
    }, [isPrimaryWindow, isSessionLoaded]);

    // Write-through flush: persist every pending debounced tab save + metadata
    // immediately, without waiting for the debounce. Used when the window is
    // about to lose focus / be hidden, so edits survive a fast close (H1).
    const flushPendingSaves = useCallback(() => {
        if (!isPrimaryWindow || !isSessionLoaded) return;

        // Clear all pending timers
        for (const timer of saveTimers.current.values()) {
            clearTimeout(timer);
        }
        saveTimers.current.clear();

        if (metadataTimer.current) {
            clearTimeout(metadataTimer.current);
            metadataTimer.current = null;
        }

        // Persist via snapshot (returned so the Electron close handshake can await it)
        return storage.saveSnapshot({
            tabs: currentTabsRef.current,
            metadata: {
                activeTabId: currentActiveTabIdRef.current,
                recentFiles: currentRecentFilesRef.current,
                settings: currentSettingsRef.current,
                tabOrder: currentTabsRef.current.map(t => t.id)
            }
        });
    }, [isPrimaryWindow, isSessionLoaded]);

    // Latest flush, for a close that waited on the load and must see post-load state.
    const flushRef = useRef(flushPendingSaves);
    flushRef.current = flushPendingSaves;

    useEffect(() => {
        // After the render that follows a finished load, so flushRef sees the loaded state.
        loadedGate?.resolve();
    }, [loadedGate]);

    // Electron: main waits for this before letting the window close (it asks the user
    // after 15s). A close during the session load waits for the load first; flushing
    // before it would save nothing and still confirm, losing edits made meanwhile.
    useEffect(() => {
        return window.electronAPI?.onCloseRequested?.(async () => {
            // Only a slow save shows the indicator; a normal one closes before it would flash.
            const indicator = setTimeout(() => setSavingOnClose(true), 400);
            try {
                // Re-check: a promotion may re-arm the gate while we wait.
                let gate;
                do {
                    gate = loadGate.current;
                    await gate.promise;
                } while (gate !== loadGate.current);
                await flushRef.current();
            } catch (err) {
                console.error('Failed to save session on close:', err);
            } finally {
                clearTimeout(indicator);
                setSavingOnClose(false);
            }
        });
    }, []);

    useEffect(() => {
        const onHide = () => {
            if (document.visibilityState === 'hidden') flushPendingSaves();
        };
        document.addEventListener('visibilitychange', onHide);
        window.addEventListener('blur', flushPendingSaves);
        return () => {
            document.removeEventListener('visibilitychange', onHide);
            window.removeEventListener('blur', flushPendingSaves);
        };
    }, [flushPendingSaves]);

    // Flush pending saves before window closes: persist snapshot + clear debounced
    // timers synchronously (last-resort best-effort; beforeunload is synchronous
    // so IndexedDB writes may not land — flushPendingSaves above on blur is the
    // reliable path).
    useEffect(() => {
        const handleBeforeUnload = () => {
            if (isPrimaryWindow && isSessionLoaded) {
                // Since beforeunload is synchronous, we can't wait for the promise.
                // However, storage operations might still complete if they start before the process dies.
                // In Electron, we could use synchronous storage or IPC, but with IDB we do our best.
                flushPendingSaves();
            }
        };

        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [flushPendingSaves, isPrimaryWindow, isSessionLoaded]);

    const clearRestoreWarning = useCallback(() => {
        setRestoreWarning(null);
    }, []);

    const clearSessionData = useCallback(async () => {
        // Locked: clearing would do nothing and the reload would bring the old session back.
        if (storage.writesLocked) {
            setRestoreWarning(KEY_UNAVAILABLE_WARNING);
            return;
        }
        await storage.clearSession();
        window.location.reload();
    }, []);

    const settingsValue = useMemo(() => ({
        settings,
        updateSettings
    }), [settings, updateSettings]);

    const tabStateValue = useMemo(() => ({
        tabs,
        activeTabId,
        isPrimaryWindow,
        isSessionLoaded,
        recentFiles,
        restoreWarning,
        savingOnClose
    }), [tabs, activeTabId, isPrimaryWindow, isSessionLoaded, recentFiles, restoreWarning, savingOnClose]);

    const actionsValue = useMemo(() => ({
        setActiveTabId,
        createTab,
        closeTab,
        updateTab,
        switchTab,
        setTabs,
        reorderTabs,
        addRecentFile,
        removeRecentFile,
        saveSession,
        clearSessionData,
        clearRestoreWarning
    }), [setActiveTabId, createTab, closeTab, updateTab, switchTab, setTabs, reorderTabs, addRecentFile, removeRecentFile, saveSession, clearSessionData, clearRestoreWarning]);

    return (
        <SettingsContext.Provider value={settingsValue}>
            <TabStateContext.Provider value={tabStateValue}>
                <ActionsContext.Provider value={actionsValue}>
                    {children}
                </ActionsContext.Provider>
            </TabStateContext.Provider>
        </SettingsContext.Provider>
    );
};
