// @vitest-environment jsdom
import { beforeEach, describe, expect, test } from 'vitest';
import {
    clearOfflineQueue,
    enqueueOfflineDoc,
    getOfflineQueue,
    removeOfflineDoc,
} from '../lib/offlineSyncQueue';

describe('offlineSyncQueue', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    test('enqueues, deduplicates, isolates per user, and removes synced docs', () => {
        enqueueOfflineDoc('user-1', {
            id: 'inv-1',
            collectionName: 'invoices',
            payload: { invoiceNumber: '2026-0001', total: 4000 },
            dbId: 'bayfatura-eu',
        });
        enqueueOfflineDoc('user-1', {
            id: 'quote-1',
            collectionName: 'quotes',
            payload: { invoiceNumber: 'AN-2026-0001', total: 1200 },
            dbId: 'bayfatura-eu',
        });
        enqueueOfflineDoc('user-2', {
            id: 'inv-99',
            collectionName: 'invoices',
            payload: { invoiceNumber: '2026-0099' },
        });

        // Deduplicate same id + collectionName
        enqueueOfflineDoc('user-1', {
            id: 'inv-1',
            collectionName: 'invoices',
            payload: { invoiceNumber: '2026-0001', total: 4500 },
            dbId: 'bayfatura-eu',
        });

        const user1Queue = getOfflineQueue('user-1');
        expect(user1Queue).toHaveLength(2);
        expect(user1Queue[0].payload.total).toBe(4500);
        expect(getOfflineQueue('user-2')).toHaveLength(1);

        removeOfflineDoc('user-1', 'invoices', 'inv-1');
        const remaining = getOfflineQueue('user-1');
        expect(remaining).toHaveLength(1);
        expect(remaining[0].id).toBe('quote-1');

        clearOfflineQueue('user-1');
        expect(getOfflineQueue('user-1')).toHaveLength(0);
        expect(getOfflineQueue('user-2')).toHaveLength(1);
    });
});
