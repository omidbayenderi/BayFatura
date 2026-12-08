export const roundCurrency = (value) => {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return 0;
    return Math.round((num + Number.EPSILON) * 100) / 100;
};

/**
 * Calculates invoice/quote totals supporting both Net (excl. VAT) and Gross (incl. VAT) input prices.
 */
export const calculateInvoiceTotals = (items = [], taxRate = 0, priceMode = 'net') => {
    const rate = Math.max(0, parseFloat(taxRate || 0) || 0);
    const rawSum = (items || []).reduce(
        (sum, item) => sum + ((parseFloat(item?.quantity || 0) || 0) * (parseFloat(item?.price || 0) || 0)),
        0
    );

    if (priceMode === 'gross' && rate > 0) {
        const total = roundCurrency(rawSum);
        const subtotal = roundCurrency(total / (1 + rate / 100));
        const tax = roundCurrency(total - subtotal);
        return { subtotal, tax, total };
    }

    const subtotal = roundCurrency(rawSum);
    const tax = roundCurrency(subtotal * (rate / 100));
    const total = roundCurrency(subtotal + tax);
    return { subtotal, tax, total };
};

/**
 * Converts an entered unit price to its Net equivalent when in Gross mode.
 */
export const getNetUnitPrice = (price, taxRate = 0, priceMode = 'net') => {
    const numericPrice = parseFloat(price || 0) || 0;
    const rate = Math.max(0, parseFloat(taxRate || 0) || 0);
    if (priceMode === 'gross' && rate > 0) {
        return roundCurrency(numericPrice / (1 + rate / 100));
    }
    return roundCurrency(numericPrice);
};

/**
 * Normalizes line items for PDF rendering, XML export (EN 16931), and Firestore persistence.
 * `item.price` is always stored as Net unit price; `item.grossPrice` preserves the entered Gross price.
 */
export const normalizeItemsForDocument = (items = [], taxRate = 0, priceMode = 'net') => {
    const rate = Math.max(0, parseFloat(taxRate || 0) || 0);
    return (items || []).map((item) => {
        const quantity = parseFloat(item?.quantity || 0) || 0;
        const enteredPrice = parseFloat(item?.price || 0) || 0;

        if (priceMode === 'gross' && rate > 0) {
            return {
                ...item,
                quantity,
                price: roundCurrency(enteredPrice / (1 + rate / 100)),
                grossPrice: enteredPrice,
            };
        }

        const { grossPrice: _removed, ...rest } = item || {};
        return {
            ...rest,
            quantity,
            price: enteredPrice,
        };
    });
};

/**
 * Restores stored items for editing in Net or Gross mode.
 */
export const restoreItemsForEditor = (items = [], priceMode = 'net') => {
    if (priceMode === 'gross') {
        return (items || []).map((item) => ({
            ...item,
            price: item?.grossPrice !== undefined ? item.grossPrice : item?.price,
        }));
    }
    return (items || []).map((item) => ({ ...item }));
};
