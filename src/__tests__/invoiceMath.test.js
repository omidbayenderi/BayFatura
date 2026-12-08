import { describe, expect, test } from 'vitest';
import {
    calculateInvoiceTotals,
    getNetUnitPrice,
    normalizeItemsForDocument,
    restoreItemsForEditor,
} from '../lib/invoiceMath';

describe('invoiceMath (Net / Gross calculations)', () => {
    test('calculates Net mode totals accurately', () => {
        const items = [{ description: 'Consulting', quantity: 1, price: 1000 }];
        const totals = calculateInvoiceTotals(items, 19, 'net');

        expect(totals).toEqual({
            subtotal: 1000,
            tax: 190,
            total: 1190,
        });
    });

    test('calculates Gross mode totals accurately for 4000 EUR at 19% VAT', () => {
        const items = [{ description: 'Service Package', quantity: 1, price: 4000 }];
        const totals = calculateInvoiceTotals(items, 19, 'gross');

        expect(totals).toEqual({
            subtotal: 3361.34,
            tax: 638.66,
            total: 4000,
        });
        expect(Number((totals.subtotal + totals.tax).toFixed(2))).toBe(4000);
    });

    test('calculates multi-item Gross mode totals accurately', () => {
        const items = [
            { description: 'Item A', quantity: 2, price: 1500 },
            { description: 'Item B', quantity: 1, price: 1000 },
        ];
        const totals = calculateInvoiceTotals(items, 19, 'gross');

        expect(totals).toEqual({
            subtotal: 3361.34,
            tax: 638.66,
            total: 4000,
        });
    });

    test('handles 0% tax rate (Kleinunternehmer / Reverse Charge) in both modes', () => {
        const items = [{ description: 'Service', quantity: 1, price: 4000 }];

        expect(calculateInvoiceTotals(items, 0, 'net')).toEqual({
            subtotal: 4000,
            tax: 0,
            total: 4000,
        });
        expect(calculateInvoiceTotals(items, 0, 'gross')).toEqual({
            subtotal: 4000,
            tax: 0,
            total: 4000,
        });
    });

    test('normalizes Gross items to Net unit price for PDF/XML and restores Gross price for editor', () => {
        const editorItems = [{ description: 'Turnkey Work', quantity: 1, price: 4000 }];
        expect(getNetUnitPrice(4000, 19, 'gross')).toBe(3361.34);

        const normalized = normalizeItemsForDocument(editorItems, 19, 'gross');
        expect(normalized).toEqual([
            { description: 'Turnkey Work', quantity: 1, price: 3361.34, grossPrice: 4000 },
        ]);

        const restored = restoreItemsForEditor(normalized, 'gross');
        expect(restored[0].price).toBe(4000);
    });
});
