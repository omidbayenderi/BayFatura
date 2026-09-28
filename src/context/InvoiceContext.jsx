import React, { createContext, useContext, useState, useEffect } from 'react';
import { getDb, getEuDb, db as defaultDb, storage, functions } from '../lib/firebase';
import {
    collection, addDoc, deleteDoc, doc, getDocFromServer, onSnapshot, query, where,
    or, orderBy, updateDoc, setDoc, getDocs, writeBatch
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { httpsCallable } from 'firebase/functions';
import { useAuth } from './AuthContext';
import { logger } from '../lib/logger';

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

// Ghost tombstones: ids of documents confirmed absent from BOTH Firestore
// databases yet still re-delivered from this browser's persistent IndexedDB
// cache on every load. Firestore's JS SDK can't evict a single cached doc, so
// we remember them per user and filter them out of every snapshot — otherwise
// a purged ghost reappears on the next F5.
const ghostKey = (uid) => `bayfatura_ghost_ids_${uid}`;
const readGhostIds = (uid) => {
    try {
        return new Set(JSON.parse(localStorage.getItem(ghostKey(uid)) || '[]'));
    } catch {
        return new Set();
    }
};
const rememberGhostId = (uid, id) => {
    try {
        const ids = readGhostIds(uid);
        ids.add(id);
        localStorage.setItem(ghostKey(uid), JSON.stringify([...ids]));
    } catch {
        // storage unavailable — the in-memory prune still applies this session
    }
};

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

        const liveDocs = (s) => {
            const ghosts = readGhostIds(currentUser.uid);
            return s.docs.filter(d => !ghosts.has(d.id)).map(d => ({ id: d.id, ...d.data() }));
        };

        const unsubInv = safeListen(qInv, (s) => {
            const all = liveDocs(s);
            const active = all.filter(d => !d.isDeleted);
            const deleted = all.filter(d => d.isDeleted);
            active.sort((a, b) => new Date(b.createdAt || b.date) - new Date(a.createdAt || a.date));
            setInvoices(active);
            setDeletedInvoices(deleted);
        }, "Invoices");

        const unsubQuo = safeListen(qQuo, (s) => {
            const all = liveDocs(s);
            setQuotes(all.filter(d => !d.isDeleted));
            setDeletedQuotes(all.filter(d => d.isDeleted));
        }, "Quotes");

        const unsubExp = safeListen(qExp, (s) => {
            const all = liveDocs(s);
            setExpenses(all.filter(d => !d.isDeleted));
            setDeletedExpenses(all.filter(d => d.isDeleted));
        }, "Expenses");

        const unsubRec = safeListen(qRec, (s) => setRecurringTemplates(s.docs.map(d => ({ id: d.id, ...d.data() }))), "Recurring");

        return () => {
            unsubProfile(); unsubCustom(); unsubInv(); unsubQuo(); unsubExp(); unsubRec();
        };
    }, [currentUser]);

    // Both regions, explicitly. `db` (from currentUser._db) is the primary; the
    // other region is the fallback. currentUser._db can be stale/unresolved or
    // the list can be fed from a persistent cache, so a document may live in
    // the region we did NOT pick — never assume.
    const dbDefault = defaultDb;
    const dbEU = getEuDb();
    const primaryDb = db === dbEU ? dbEU : dbDefault;
    const secondaryDb = primaryDb === dbEU ? dbDefault : dbEU;

    // Two-phase write: updateDoc on the primary; on not-found retry on the
    // secondary. Returns true if a write landed, false if the document is in
    // neither region. Any other error (permission-denied, unavailable, ...)
    // is real and propagates.
    const updateWithFallback = async (collectionName, id, data) => {
        for (const target of [primaryDb, secondaryDb]) {
            try {
                await updateDoc(doc(target, collectionName, id), data);
                return true;
            } catch (err) {
                if (!isNotFoundError(err)) throw err;
            }
        }
        return false;
    };

    // Edit/finalize/status: never silently drop a user's save — if the
    // document is in neither region, that's a real error.
    const mutateAcrossDbs = async (collectionName, id, data) => {
        const landed = await updateWithFallback(collectionName, id, data);
        if (!landed) {
            throw new Error(`${collectionName}/${id} not found in bayfatura-eu or (default) — it may already be gone.`);
        }
    };

    // A document absent from both regions is a ghost: a stale row re-delivered
    // from the browser's IndexedDB cache. Nothing exists server-side to write,
    // so drop it from state and tombstone its id so F5 doesn't resurrect it.
    const purgeGhost = (id, pruneState) => {
        rememberGhostId(currentUser.uid, id);
        pruneState();
        return { ghost: true };
    };

    // Soft-delete / restore.
    const softMutateOrPurge = async (collectionName, id, data, pruneState) => {
        const landed = await updateWithFallback(collectionName, id, data);
        return landed ? { ghost: false } : purgeGhost(id, pruneState);
    };

    // Permanent delete. deleteDoc succeeds even on a missing doc (no
    // not-found to key off), so confirm existence against the server first —
    // a cache read would just echo the ghost back.
    const hardDeleteOrPurge = async (collectionName, id, pruneState) => {
        for (const target of [primaryDb, secondaryDb]) {
            let exists = false;
            try {
                exists = (await getDocFromServer(doc(target, collectionName, id))).exists();
            } catch (err) {
                // Rules can't evaluate a missing doc, so a read of one may come
                // back permission-denied — for an owner-only doc, that means
                // "not here".
                if (err?.code !== 'permission-denied' && !isNotFoundError(err)) throw err;
            }
            if (exists) {
                await deleteDoc(doc(target, collectionName, id));
                return { ghost: false };
            }
        }
        return purgeGhost(id, pruneState);
    };

    // Data Actions
    const saveInvoice = async (d) => {
        await checkInvoiceLimitFn();
        const payload = cleanData({ ...d, userId: currentUser.uid, createdAt: new Date().toISOString() });
        const ref = await addDoc(collection(db, 'invoices'), payload);
        return { id: ref.id, ...payload };
    };

    const pruneInvoice = (id) => { setInvoices(prev => prev.filter(x => x.id !== id)); setDeletedInvoices(prev => prev.filter(x => x.id !== id)); };
    const pruneDeletedInvoice = (id) => setDeletedInvoices(prev => prev.filter(x => x.id !== id));

    const deleteInvoice = async (id) => await softMutateOrPurge('invoices', id, { isDeleted: true, deletedAt: new Date().toISOString() }, () => pruneInvoice(id));
    const restoreInvoice = async (id) => await softMutateOrPurge('invoices', id, { isDeleted: false, deletedAt: null }, () => pruneDeletedInvoice(id));
    const deleteInvoicePermanently = async (id) => await hardDeleteOrPurge('invoices', id, () => pruneDeletedInvoice(id));
    // GoBD: once finalized, an invoice's booking-relevant data must not change.
    // Editing/deleting are blocked in the UI (InvoiceEdit/InvoiceView); only a
    // cancellation (Storno) invoice may be issued against it afterward.
    const finalizeInvoice = async (id) => await mutateAcrossDbs('invoices', id, { isFinalized: true, finalizedAt: new Date().toISOString() });

    const updateInvoice = async (id, d) => await mutateAcrossDbs('invoices', id, cleanData(d));
    const updateInvoiceStatus = async (id, s) => await mutateAcrossDbs('invoices', id, { status: s });

    const saveQuote = async (d) => {
        await checkInvoiceLimitFn();
        const payload = cleanData({ ...d, userId: currentUser.uid, createdAt: new Date().toISOString() });
        const ref = await addDoc(collection(db, 'quotes'), payload);
        return { id: ref.id, ...payload };
    };

    const pruneQuote = (id) => { setQuotes(prev => prev.filter(x => x.id !== id)); setDeletedQuotes(prev => prev.filter(x => x.id !== id)); };
    const pruneDeletedQuote = (id) => setDeletedQuotes(prev => prev.filter(x => x.id !== id));

    const deleteQuote = async (id) => await softMutateOrPurge('quotes', id, { isDeleted: true, deletedAt: new Date().toISOString() }, () => pruneQuote(id));
    const restoreQuote = async (id) => await softMutateOrPurge('quotes', id, { isDeleted: false, deletedAt: null }, () => pruneDeletedQuote(id));
    const deleteQuotePermanently = async (id) => await hardDeleteOrPurge('quotes', id, () => pruneDeletedQuote(id));
    const updateQuote = async (id, d) => await mutateAcrossDbs('quotes', id, cleanData(d));

    const saveExpense = async (d) => {
        const payload = cleanData({ ...d, userId: currentUser.uid, createdAt: new Date().toISOString() });
        await addDoc(collection(db, 'expenses'), payload);
    };

    const pruneExpense = (id) => { setExpenses(prev => prev.filter(x => x.id !== id)); setDeletedExpenses(prev => prev.filter(x => x.id !== id)); };
    const pruneDeletedExpense = (id) => setDeletedExpenses(prev => prev.filter(x => x.id !== id));

    const deleteExpense = async (id) => await softMutateOrPurge('expenses', id, { isDeleted: true, deletedAt: new Date().toISOString() }, () => pruneExpense(id));
    const restoreExpense = async (id) => await softMutateOrPurge('expenses', id, { isDeleted: false, deletedAt: null }, () => pruneDeletedExpense(id));
    const deleteExpensePermanently = async (id) => await hardDeleteOrPurge('expenses', id, () => pruneDeletedExpense(id));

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
