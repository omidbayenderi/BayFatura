const OFFLINE_QUEUE_PREFIX = 'bayfatura_offline_queue_';

const getQueueKey = (uid) => `${OFFLINE_QUEUE_PREFIX}${uid}`;

const hasStorage = () => {
    try {
        return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
    } catch {
        return false;
    }
};

export const getOfflineQueue = (uid) => {
    if (!uid || !hasStorage()) return [];
    try {
        const raw = window.localStorage.getItem(getQueueKey(uid));
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const writeOfflineQueue = (uid, queue) => {
    if (!uid || !hasStorage()) return;
    try {
        if (!queue || queue.length === 0) {
            window.localStorage.removeItem(getQueueKey(uid));
        } else {
            window.localStorage.setItem(getQueueKey(uid), JSON.stringify(queue));
        }
    } catch {
        // Ignore storage quota or private browsing errors
    }
};

export const enqueueOfflineDoc = (uid, entry) => {
    if (!uid || !entry?.id || !entry?.collectionName) return [];
    const queue = getOfflineQueue(uid);
    const nextEntry = {
        id: entry.id,
        collectionName: entry.collectionName,
        payload: entry.payload,
        dbId: entry.dbId || '(default)',
        queuedAt: entry.queuedAt || new Date().toISOString(),
    };
    const existingIndex = queue.findIndex(
        (item) => item.id === nextEntry.id && item.collectionName === nextEntry.collectionName
    );
    const nextQueue = existingIndex >= 0
        ? queue.map((item, idx) => (idx === existingIndex ? nextEntry : item))
        : [...queue, nextEntry];

    writeOfflineQueue(uid, nextQueue);
    return nextQueue;
};

export const removeOfflineDoc = (uid, collectionName, id) => {
    if (!uid || !collectionName || !id) return [];
    const queue = getOfflineQueue(uid);
    const nextQueue = queue.filter(
        (item) => !(item.id === id && item.collectionName === collectionName)
    );
    writeOfflineQueue(uid, nextQueue);
    return nextQueue;
};

export const clearOfflineQueue = (uid) => {
    if (!uid || !hasStorage()) return;
    try {
        window.localStorage.removeItem(getQueueKey(uid));
    } catch {
        // Ignore storage errors
    }
};
