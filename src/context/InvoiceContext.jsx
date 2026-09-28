import React, { createContext, useContext, useState, useEffect } from 'react';
import { getDb, getEuDb, db as defaultDb, storage, functions } from '../lib/firebase';
import {
    collection, addDoc, deleteDoc, doc, onSnapshot, query, where,
    orderBy, updateDoc, setDoc, getDocs, writeBatch
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { httpsCallable } from 'firebase/functions';
import { useAuth } from './AuthContext';
import { logger } from '../lib/logger';

// Global cache reset helper for browser console / diagnostics
if (typeof window !== 'undefined') {
    window.bayfaturaResetCache = async () => {
        console.info('[BayFatura] Resetting local client cache & IndexedDB...');
        try {
            if (window.indexedDB && window.indexedDB.databases) {
                const dbs = await window.indexedDB.databases();
                for (const d of dbs) {
                    if (d.name && (d.name.includes('firestore') || d.name.includes('firebase') || d.name.includes('bayfatura'))) {
                        window.indexedDB.deleteDatabase(d.name);
                        console.info('[BayFatura] Cleared IndexedDB:', d.name);
                    }
                }
            }
        } catch (e) {
            console.warn('[BayFatura] Cache reset warning:', e?.message);
        }
        window.location.reload();
    };
}

const checkInvoiceLimitFn = httpsCallable(functions, 'checkInvoiceLimit');

/**
 * Uploads a File object to Firebase Storage and returns the public download URL.
 * Path: users/{uid}/assets/{filename}
 */
export const uploadToStorage = async (uid, file, filename) => {
    const storageRef = ref(storage, `users/${uid}/assets/${filename}`);
    await uploadBytes(storageRef, file);
    return await getDownloadURL(storageRef);
};

/**
 * Deletes a file from Firebase Storage by its download URL.
 * Silently ignores errors (e.g. file already deleted).
 */
export const deleteFromStorage = async (downloadUrl) => {
    try {
        const storageRef = ref(storage, downloadUrl);
        await deleteObject(storageRef);
    } catch (e) {
        // Ignore - file may not exist
    }
};

const InvoiceContext = createContext();

const INITIAL_COMPANY_PROFILE = {
    companyName: '', owner: '', companyEmail: '', companyPhone: '', website: '',
    taxId: '', vatId: '', street: '', houseNum: '', zip: '', city: '',
    bankName: '', iban: '', bic: '', 
    logo: null, signature: null, stamp: null,
    paymentTerms: '', industry: 'general'
};

// Fields a user is allowed to edit on their own users/{uid} profile via
// Settings / Onboarding. Mirrors the `userEditableKeys()` allow-list in
// firestore.rules — keep the two in sync.
const PROFILE_EDITABLE_KEYS = [
    'name', 'companyName', 'email', 'avatar', 'phone', 'address', 'city', 'country', 'language',
    // Company profile fields edited from Settings.
    'owner', 'companyEmail', 'companyPhone', 'website',
    'taxId', 'vatId', 'street', 'houseNum', 'zip',
    'bankName', 'iban', 'bic',
    'logo', 'signature', 'signatureUrl', 'stamp', 'stampUrl',
    'paymentTerms', 'industry', 'industryData', 'logoDisplayMode',
    'kleinunternehmer', 'kleinunternehmerText',
    'defaultCurrency', 'defaultTaxRate',
    'paypalMe', 'stripeLink', 'atValidationCode', 'invoiceSeries',
    'ptQrEnabled', 'ptDocType',
    'stripePublicKey', 'paypalClientId',
];

const isNotFoundError = (err) =>
    err?.code === 'not-found' || /No document to update/i.test(err?.message || '');

export const InvoiceProvider = ({ children }) => {
    const { currentUser } = useAuth();
    // Route all Firestore reads/writes to the user's assigned DB
    const db = getDb(currentUser?._db);
    const [invoices, setInvoices] = useState([]);
    const [quotes, setQuotes] = useState([]);
    const [expenses, setExpenses] = useState([]);
    const [deletedInvoices, setDeletedInvoices] = useState([]);
    const [deletedQuotes, setDeletedQuotes] = useState([]);
    const [deletedExpenses, setDeletedExpenses] = useState([]);
    const [recurringTemplates, setRecurringTemplates] = useState([]);
    const [companyProfile, setCompanyProfile] = useState(INITIAL_COMPANY_PROFILE);
    const [invoiceCustomization, setInvoiceCustomization] = useState({
        primaryColor: '#3b82f6', secondaryColor: '#1e293b', fontFamily: 'Inter',
        template: 'classic', showLogo: true, showTax: true, showTotalInWords: false,
        notes: '', quoteValidityDays: 30
    });
    const [expenseCategories, setExpenseCategories] = useState([
        'spareParts', 'rent', 'marketing', 'software', 'insurance', 'materials', 'fuel', 'food', 'office', 'other'
    ]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        if (!currentUser) {
            setInvoices([]); setQuotes([]); setExpenses([]); setRecurringTemplates([]);
            setDeletedInvoices([]); setDeletedQuotes([]); setDeletedExpenses([]);
            setLoading(false);
            return;
        }

        // Defensive Listener Wrapper
        const safeListen = (refOrQuery, callback, contextName) => {
            return onSnapshot(refOrQuery, callback, (err) => {
                console.warn(`${contextName} listener error:`, err.code);
                // Silently handle permission-denied during auth transition
                if (err.code === 'permission-denied') setLoading(false);
            });
        };

        // 1. Profile & Settings
        const unsubProfile = safeListen(doc(db, 'users', currentUser.uid), (s) => {
            if (s.exists()) {
                const data = s.data();
                setCompanyProfile(prev => ({ 
                    ...prev, 
                    ...data,
                    companyEmail: data.companyEmail || data.email || currentUser.email || prev.companyEmail 
                }));
            } else {
                // If profile doesn't exist, at least set the email from auth
                setCompanyProfile(prev => ({ ...prev, companyEmail: currentUser.email || prev.companyEmail }));
            }
            setLoading(false);
        }, "Profile");

        const unsubCustom = safeListen(doc(db, 'customizations', currentUser.uid), (s) => {
            if (s.exists()) {
                const data = s.data();
                setInvoiceCustomization(prev => ({ ...prev, ...data }));
                if (data.expenseCategories) setExpenseCategories(data.expenseCategories);
            }
        }, "Customization");

        // 2. Data Queries
        const qParams = where('userId', '==', currentUser.uid);
        
        const qInv = query(collection(db, 'invoices'), qParams);
        const qQuo = query(collection(db, 'quotes'), qParams);
        const qExp = query(collection(db, 'expenses'), qParams);
        const qRec = query(collection(db, 'recurring_templates'), qParams);

        const unsubInv = safeListen(qInv, (s) => {
            const all = s.docs.map(d => ({ id: d.id, ...d.data() }));
            const active = all.filter(d => !d.isDeleted);
            const deleted = all.filter(d => d.isDeleted);
            active.sort((a, b) => new Date(b.createdAt || b.date) - new Date(a.createdAt || a.date));
            setInvoices(active);
            setDeletedInvoices(deleted);
        }, "Invoices");

        const unsubQuo = safeListen(qQuo, (s) => {
            const all = s.docs.map(d => ({ id: d.id, ...d.data() }));
            setQuotes(all.filter(d => !d.isDeleted));
            setDeletedQuotes(all.filter(d => d.isDeleted));
        }, "Quotes");

        const unsubExp = safeListen(qExp, (s) => {
            const all = s.docs.map(d => ({ id: d.id, ...d.data() }));
            setExpenses(all.filter(d => !d.isDeleted));
            setDeletedExpenses(all.filter(d => d.isDeleted));
        }, "Expenses");

        const unsubRec = safeListen(qRec, (s) => setRecurringTemplates(s.docs.map(d => ({ id: d.id, ...d.data() }))), "Recurring");

        return () => {
            unsubProfile(); unsubCustom(); unsubInv(); unsubQuo(); unsubExp(); unsubRec();
        };
    }, [currentUser, db]);

    // Data Actions - Standard Single-Instance Firestore Operations
    const saveInvoice = async (d) => {
        await checkInvoiceLimitFn();
        const payload = cleanData({ ...d, userId: currentUser.uid, createdAt: new Date().toISOString() });
        const ref = await addDoc(collection(db, 'invoices'), payload);
        return { id: ref.id, ...payload };
    };

    const deleteInvoice = async (id) => {
        const invoiceRef = doc(db, 'invoices', id);
        const payload = { isDeleted: true, deletedAt: new Date().toISOString() };
        let updated = false;

        try {
            await updateDoc(invoiceRef, payload);
            updated = true;
        } catch (err) {
            console.warn(`[InvoiceContext] updateDoc failed on deleteInvoice(${id}):`, err?.message);
            if (isNotFoundError(err)) {
                try {
                    const alternateDb = currentUser?._db === 'bayfatura-eu' ? defaultDb : getEuDb();
                    if (alternateDb && alternateDb !== db) {
                        await updateDoc(doc(alternateDb, 'invoices', id), payload);
                        updated = true;
                    }
                } catch (altErr) {
                    logger.warn('[InvoiceContext] Alternate db fallback error:', altErr);
                }

                if (!updated) {
                    setInvoices(prev => prev.filter(x => x.id !== id));
                    setDeletedInvoices(prev => prev.filter(x => x.id !== id));
                    return { success: true, removed: true };
                }
            } else {
                try {
                    await setDoc(invoiceRef, { ...payload, userId: currentUser.uid }, { merge: true });
                } catch (setErr) {
                    if (isNotFoundError(setErr)) {
                        setInvoices(prev => prev.filter(x => x.id !== id));
                        setDeletedInvoices(prev => prev.filter(x => x.id !== id));
                        return { success: true, removed: true };
                    }
                    throw setErr;
                }
            }
        }

        // Also attempt to soft-delete on alternate DB if exists
        try {
            const alternateDb = currentUser?._db === 'bayfatura-eu' ? defaultDb : getEuDb();
            if (alternateDb && alternateDb !== db) {
                await updateDoc(doc(alternateDb, 'invoices', id), payload).catch(() => {});
            }
        } catch (ignored) {
            logger.warn('[InvoiceContext] Alternate db soft-delete skipped:', ignored);
        }

        setInvoices(prev => prev.filter(x => x.id !== id));
        return { success: true };
    };

    const restoreInvoice = async (id) => {
        const invoiceRef = doc(db, 'invoices', id);
        const payload = { isDeleted: false, deletedAt: null };
        try {
            await updateDoc(invoiceRef, payload);
        } catch (err) {
            console.warn(`[InvoiceContext] updateDoc failed on restoreInvoice(${id}):`, err?.message);
            if (isNotFoundError(err)) {
                setDeletedInvoices(prev => prev.filter(x => x.id !== id));
                return { success: true, removed: true };
            }
            try {
                await setDoc(invoiceRef, { ...payload, userId: currentUser.uid }, { merge: true });
            } catch (setErr) {
                if (isNotFoundError(setErr)) {
                    setDeletedInvoices(prev => prev.filter(x => x.id !== id));
                    return { success: true, removed: true };
                }
                throw setErr;
            }
        }
        setDeletedInvoices(prev => prev.filter(x => x.id !== id));
        return { success: true };
    };

    const deleteInvoicePermanently = async (id) => {
        const invoiceRef = doc(db, 'invoices', id);
        try {
            await deleteDoc(invoiceRef);
        } catch (err) {
            if (!isNotFoundError(err)) throw err;
        }

        // Cross-DB permanent deletion safety: also ensure removed from alternate db
        try {
            const alternateDb = currentUser?._db === 'bayfatura-eu' ? defaultDb : getEuDb();
            if (alternateDb && alternateDb !== db) {
                await deleteDoc(doc(alternateDb, 'invoices', id)).catch(() => {});
            }
        } catch (ignored) {
            logger.warn('[InvoiceContext] Alternate db hard-delete skipped:', ignored);
        }

        setDeletedInvoices(prev => prev.filter(x => x.id !== id));
        setInvoices(prev => prev.filter(x => x.id !== id));
        return { success: true };
    };

    const finalizeInvoice = async (id) => {
        await updateDoc(doc(db, 'invoices', id), { isFinalized: true, finalizedAt: new Date().toISOString() });
    };

    const updateInvoice = async (id, d) => {
        await updateDoc(doc(db, 'invoices', id), cleanData(d));
    };

    const updateInvoiceStatus = async (id, s) => {
        await updateDoc(doc(db, 'invoices', id), { status: s });
    };

    const saveQuote = async (d) => {
        await checkInvoiceLimitFn();
        const payload = cleanData({ ...d, userId: currentUser.uid, createdAt: new Date().toISOString() });
        const ref = await addDoc(collection(db, 'quotes'), payload);
        return { id: ref.id, ...payload };
    };

    const deleteQuote = async (id) => {
        const quoteRef = doc(db, 'quotes', id);
        const payload = { isDeleted: true, deletedAt: new Date().toISOString() };
        try {
            await updateDoc(quoteRef, payload);
        } catch (err) {
            if (isNotFoundError(err)) {
                setQuotes(prev => prev.filter(x => x.id !== id));
                setDeletedQuotes(prev => prev.filter(x => x.id !== id));
                return { success: true, removed: true };
            }
            await setDoc(quoteRef, { ...payload, userId: currentUser.uid }, { merge: true });
        }
        setQuotes(prev => prev.filter(x => x.id !== id));
        return { success: true };
    };

    const restoreQuote = async (id) => {
        const quoteRef = doc(db, 'quotes', id);
        const payload = { isDeleted: false, deletedAt: null };
        try {
            await updateDoc(quoteRef, payload);
        } catch (err) {
            if (isNotFoundError(err)) {
                setDeletedQuotes(prev => prev.filter(x => x.id !== id));
                return { success: true, removed: true };
            }
            await setDoc(quoteRef, { ...payload, userId: currentUser.uid }, { merge: true });
        }
        setDeletedQuotes(prev => prev.filter(x => x.id !== id));
        return { success: true };
    };

    const deleteQuotePermanently = async (id) => {
        const quoteRef = doc(db, 'quotes', id);
        try {
            await deleteDoc(quoteRef);
        } catch (err) {
            if (!isNotFoundError(err)) throw err;
        }

        try {
            const alternateDb = currentUser?._db === 'bayfatura-eu' ? defaultDb : getEuDb();
            if (alternateDb && alternateDb !== db) {
                await deleteDoc(doc(alternateDb, 'quotes', id)).catch(() => {});
            }
        } catch (ignored) {
            logger.warn('[InvoiceContext] Alternate db quote hard-delete skipped:', ignored);
        }

        setDeletedQuotes(prev => prev.filter(x => x.id !== id));
        setQuotes(prev => prev.filter(x => x.id !== id));
        return { success: true };
    };

    const updateQuote = async (id, d) => {
        await updateDoc(doc(db, 'quotes', id), cleanData(d));
    };

    const saveExpense = async (d) => {
        const payload = cleanData({ ...d, userId: currentUser.uid, createdAt: new Date().toISOString() });
        await addDoc(collection(db, 'expenses'), payload);
    };

    const deleteExpense = async (id) => {
        const expenseRef = doc(db, 'expenses', id);
        const payload = { isDeleted: true, deletedAt: new Date().toISOString() };
        try {
            await updateDoc(expenseRef, payload);
        } catch (err) {
            if (isNotFoundError(err)) {
                setExpenses(prev => prev.filter(x => x.id !== id));
                setDeletedExpenses(prev => prev.filter(x => x.id !== id));
                return { success: true, removed: true };
            }
            await setDoc(expenseRef, { ...payload, userId: currentUser.uid }, { merge: true });
        }
        setExpenses(prev => prev.filter(x => x.id !== id));
        return { success: true };
    };

    const restoreExpense = async (id) => {
        const expenseRef = doc(db, 'expenses', id);
        const payload = { isDeleted: false, deletedAt: null };
        try {
            await updateDoc(expenseRef, payload);
        } catch (err) {
            if (isNotFoundError(err)) {
                setDeletedExpenses(prev => prev.filter(x => x.id !== id));
                return { success: true, removed: true };
            }
            await setDoc(expenseRef, { ...payload, userId: currentUser.uid }, { merge: true });
        }
        setDeletedExpenses(prev => prev.filter(x => x.id !== id));
        return { success: true };
    };

    const deleteExpensePermanently = async (id) => {
        const expenseRef = doc(db, 'expenses', id);
        try {
            await deleteDoc(expenseRef);
        } catch (err) {
            if (!isNotFoundError(err)) throw err;
        }

        try {
            const alternateDb = currentUser?._db === 'bayfatura-eu' ? defaultDb : getEuDb();
            if (alternateDb && alternateDb !== db) {
                await deleteDoc(doc(alternateDb, 'expenses', id)).catch(() => {});
            }
        } catch (ignored) {
            logger.warn('[InvoiceContext] Alternate db expense hard-delete skipped:', ignored);
        }

        setDeletedExpenses(prev => prev.filter(x => x.id !== id));
        setExpenses(prev => prev.filter(x => x.id !== id));
        return { success: true };
    };

    const saveRecurringTemplate = async (d) => {
        const payload = cleanData({ ...d, userId: currentUser.uid, createdAt: new Date().toISOString(), active: true });
        await addDoc(collection(db, 'recurring_templates'), payload);
    };
    const updateRecurringTemplate = async (id, data) => {
        await updateDoc(doc(db, 'recurring_templates', id), cleanData({ ...data, updatedAt: new Date().toISOString() }));
    };
    const deleteRecurringTemplate = async (id) => await deleteDoc(doc(db, 'recurring_templates', id));

    // Recursively removes undefined values from data to prevent Firestore errors
    const cleanData = (obj) => {
        if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return obj;
        const clean = {};
        Object.keys(obj).forEach(key => {
            if (obj[key] !== undefined) {
                // Recursively clean nested objects (e.g. industryData)
                if (obj[key] !== null && typeof obj[key] === 'object' && !Array.isArray(obj[key])) {
                    clean[key] = cleanData(obj[key]);
                } else if (Array.isArray(obj[key])) {
                    // Clean arrays of objects too (e.g. invoice items)
                    clean[key] = obj[key].map(item =>
                        (item !== null && typeof item === 'object') ? cleanData(item) : item
                    );
                } else {
                    clean[key] = obj[key];
                }
            }
        });
        return clean;
    };

    const updateProfile = async (d) => {
        if (!currentUser) return;
        const clean = cleanData(d);
        // Only persist fields the Firestore rules allow a user to edit on
        // their own users/{uid} doc. Everything else (plan, role, tenantId,
        // createdAt, _db, …) must never be written from the client — this is
        // what previously caused "Missing or insufficient permissions" when
        // Settings sent the whole companyProfile object back.
        const sanitized = {};
        for (const key of PROFILE_EDITABLE_KEYS) {
            if (clean[key] !== undefined) sanitized[key] = clean[key];
        }

        if (Object.keys(sanitized).length === 0) return;
        await setDoc(doc(db, 'users', currentUser.uid), sanitized, { merge: true });
    };

    const updateCustomization = async (d) => {
        if (!currentUser) return;
        const sanitizedData = cleanData(d);
        await setDoc(doc(db, 'customizations', currentUser.uid), sanitizedData, { merge: true });
    };

    const clearAllData = async () => {
        if (!currentUser) return;
        const colls = ['invoices', 'quotes', 'expenses', 'recurring_templates'];
        for (const c of colls) {
            const q = query(collection(db, c), where('userId', '==', currentUser.uid));
            const snap = await getDocs(q);
            const batch = writeBatch(db);
            snap.docs.forEach(d => batch.delete(d.ref));
            await batch.commit();
        }
    };

    const addExpenseCategory = async (cat) => {
        if (!cat) return;
        if (!expenseCategories.includes(cat)) {
            const newCategories = [...expenseCategories, cat];
            setExpenseCategories(newCategories);
            if (currentUser) {
                await setDoc(doc(db, 'customizations', currentUser.uid), { expenseCategories: newCategories }, { merge: true });
            }
        }
    };

    const exportToCSV = (data, filename) => {
        if (!data || data.length === 0) return;

        const headers = Object.keys(data[0]).join(',');
        const rows = data.map(obj => {
            return Object.values(obj).map(val => {
                const str = String(val).replace(/"/g, '""');
                return `"${str}"`;
            }).join(',');
        });

        const csv = `${headers}\n${rows.join('\n')}`;
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        const url = URL.createObjectURL(blob);
        link.setAttribute('href', url);
        link.setAttribute('download', `${filename}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    return (
        <InvoiceContext.Provider value={{ 
            invoices, quotes, expenses, recurringTemplates, companyProfile, invoiceCustomization, loading, 
            deletedInvoices, deletedQuotes, deletedExpenses,
            saveInvoice, deleteInvoice, restoreInvoice, deleteInvoicePermanently, finalizeInvoice, updateInvoice, updateInvoiceStatus,
            saveQuote, deleteQuote, restoreQuote, deleteQuotePermanently, updateQuote, saveExpense, deleteExpense, restoreExpense, deleteExpensePermanently, saveRecurringTemplate, updateRecurringTemplate, deleteRecurringTemplate,
            updateProfile, updateCustomization,
            clearAllData,
            expenseCategories, addExpenseCategory, exportToCSV,
            CURRENCIES: [{ code: 'EUR', symbol: '€', label: 'Euro' }, { code: 'USD', symbol: '$', label: 'US Dollar' }, { code: 'TRY', symbol: '₺', label: 'Türk Lirası' }],
            STATUSES: { draft: { label: 'Entwurf', color: '#94a3b8' }, sent: { label: 'Gesendet', color: '#3b82f6' }, paid: { label: 'Bezahlt', color: '#10b981' }, overdue: { label: 'Überfällig', color: '#ef4444' } }
        }}>
            {children}
        </InvoiceContext.Provider>
    );
};

export const useInvoice = () => useContext(InvoiceContext);
