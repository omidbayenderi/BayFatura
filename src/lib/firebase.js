import { initializeApp } from 'firebase/app';
import {
    GoogleAuthProvider,
    OAuthProvider,
    indexedDBLocalPersistence,
    browserLocalPersistence,
    browserSessionPersistence,
    initializeAuth,
    browserPopupRedirectResolver,
} from 'firebase/auth';
import {
    initializeFirestore,
    getFirestore,
    persistentLocalCache,
    persistentMultipleTabManager,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import { getFunctions } from 'firebase/functions';
import { logger } from './logger';
import { Capacitor } from '@capacitor/core';

const FIRST_PARTY_CUSTOM_HOSTS = new Set([
    'bayinvoice.com',
    'www.bayinvoice.com',
    'bayfatura.com',
    'www.bayfatura.com',
]);

export const resolveFirebaseAuthDomain = ({ authDomain, projectId, appEnv, hostname }) => {
    if (!authDomain || !projectId) {
        return authDomain;
    }

    const currentHost = hostname || (typeof window !== 'undefined' ? window.location.hostname : '');
    if (appEnv === 'production') {
        if (currentHost && FIRST_PARTY_CUSTOM_HOSTS.has(currentHost) && currentHost !== authDomain) {
            return currentHost;
        }
        return authDomain;
    }

    const isPreviewOrLocalHost = currentHost === 'localhost'
        || currentHost === '127.0.0.1'
        || currentHost.endsWith('.web.app')
        || currentHost.endsWith('.firebaseapp.com');
    const isCustomAuthDomain = !authDomain.endsWith('.firebaseapp.com')
        && !authDomain.endsWith('.web.app')
        && !authDomain.includes('localhost');

    if (isPreviewOrLocalHost && isCustomAuthDomain) {
        return `${projectId}.firebaseapp.com`;
    }

    return authDomain;
};

const firebaseConfig = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: resolveFirebaseAuthDomain({
        authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
        projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
        appEnv: import.meta.env.VITE_APP_ENV,
    }),
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID,
    measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID
};

const app = initializeApp(firebaseConfig);

// Initialize Auth explicitly so Safari redirect flows have deterministic persistence.
export const auth = (() => {
    const persistence = Capacitor.isNativePlatform()
        ? indexedDBLocalPersistence
        : [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence];

    return initializeAuth(app, {
        persistence,
        popupRedirectResolver: browserPopupRedirectResolver
    });
})();

// ── Multi-region Firestore ────────────────────────────────────────────────────
// EU users (GDPR) → bayfatura-eu DB (eur3 Frankfurt)
// All others       → (default) DB  (nam5 US/global)
//
// The user's DB assignment is determined at registration (users/{uid}._db)
// and never changes. getDb() reads from localStorage for fast access.

export const EU_COUNTRIES = new Set([
    'DE', 'AT', 'CH', 'FR', 'ES', 'PT', 'NL', 'BE', 'IT', 'SE', 'NO', 'DK', 'FI',
    'PL', 'CZ', 'SK', 'HU', 'RO', 'BG', 'HR', 'SI', 'EE', 'LV', 'LT', 'LU',
    'IE', 'GR', 'CY', 'MT', 'IS', 'LI',
]);

export const DB_REGIONS = {
    global: '(default)',   // nam5 — US / global
    eu: 'bayfatura-eu', // eur3 — Frankfurt
};

export const getDbIdForCountry = (country) =>
    EU_COUNTRIES.has((country || '').toUpperCase())
        ? DB_REGIONS.eu
        : DB_REGIONS.global;

const firestoreSettings = {
    experimentalAutoDetectLongPolling: true,
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
};

// Default DB (global) — used before user country is known
export const db = initializeFirestore(app, firestoreSettings);

// EU DB — lazily initialized on first EU user access with long polling & offline cache
let _euDb = null;
export const getEuDb = () => {
    if (!_euDb) {
        try {
            _euDb = initializeFirestore(app, firestoreSettings, DB_REGIONS.eu);
        } catch {
            _euDb = getFirestore(app, DB_REGIONS.eu);
        }
    }
    return _euDb;
};

/**
 * Returns the correct Firestore instance for a given user.
 * @param {string|null} dbId — value of users/{uid}._db ('bayfatura-eu' or null)
 */
export const getDb = (dbId) =>
    dbId === DB_REGIONS.eu ? getEuDb() : db;

export const storage = getStorage(app);
export const functions = getFunctions(app, 'europe-west3');

const getStoredCookieConsent = () => {
    if (typeof window === 'undefined') return null;
    try {
        return JSON.parse(localStorage.getItem('bayfatura_cookie_consent') || 'null');
    } catch {
        return null;
    }
};

const hasAnalyticsConsent = () => getStoredCookieConsent()?.analytics === true;

const PUBLIC_SEO_PAGE_PATTERNS = [
    /^\/[a-z]{2}\/rechnung-erstellen\/[^/]+\/?$/,
    /^\/[a-z]{2}\/criar-fatura\/[^/]+\/?$/,
    /^\/[a-z]{2}\/crear-factura\/[^/]+\/?$/,
    /^\/[a-z]{2}\/creer-facture\/[^/]+\/?$/,
    /^\/[a-z]{2}\/invoice-template\/[^/]+\/?$/,
];

const isPublicSeoPage = () => {
    if (typeof window === 'undefined') return false;
    return PUBLIC_SEO_PAGE_PATTERNS.some((pattern) => pattern.test(window.location.pathname));
};

// Analytics - only in production, when measurementId exists, and after consent.
export let analytics = null;
export const enableAnalytics = async () => {
    if (analytics || typeof window === 'undefined' || !firebaseConfig.measurementId || !import.meta.env.PROD) {
        return analytics;
    }

    try {
        const { getAnalytics, isSupported } = await import('firebase/analytics');
        if (!(await isSupported())) {
            logger.info('Firebase', 'Analytics desteklenmeyen ortamda atlandı');
            return null;
        }

        analytics = getAnalytics(app);
        return analytics;
    } catch (err) {
        logger.warn('Firebase', 'Analytics yüklenemedi', err);
        return null;
    }
};

if (typeof window !== 'undefined' && hasAnalyticsConsent()) {
    import('firebase/analytics').then(async ({ getAnalytics, isSupported }) => {
        if (!(await isSupported())) {
            logger.info('Firebase', 'Analytics desteklenmeyen ortamda atlandı');
            return;
        }

        analytics = getAnalytics(app);
    }).catch((err) => {
        logger.warn('Firebase', 'Analytics yüklenemedi', err);
    });
}

// App Check — security layer. Requires VITE_FIREBASE_APP_CHECK_KEY in .env.
// To configure staging: Firebase Console → App Check → Register app → reCAPTCHA v3 site key
// → add key to .env.preview as VITE_FIREBASE_APP_CHECK_KEY
if (import.meta.env.VITE_FIREBASE_APP_CHECK_KEY && !isPublicSeoPage()) {
    import('firebase/app-check').then(({ initializeAppCheck, ReCaptchaV3Provider }) => {
        initializeAppCheck(app, {
            provider: new ReCaptchaV3Provider(import.meta.env.VITE_FIREBASE_APP_CHECK_KEY),
            isTokenAutoRefreshEnabled: true
        });
    }).catch((err) => {
        logger.warn('Firebase', 'App Check yüklenemedi', err);
    });
} else if (import.meta.env.PROD && !isPublicSeoPage()) {
    console.error('[BayFatura] VITE_FIREBASE_APP_CHECK_KEY is not set — App Check disabled in production!');
} else if (!isPublicSeoPage()) {
    console.warn('[BayFatura] App Check disabled — set VITE_FIREBASE_APP_CHECK_KEY in .env.preview to enable for staging.');
}

// Providers
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
    prompt: 'select_account',
    // Ensure redirect URI is properly handled
    access_type: 'online'
});
export const microsoftProvider = new OAuthProvider('microsoft.com');
microsoftProvider.addScope('email');
microsoftProvider.addScope('profile');
microsoftProvider.setCustomParameters({
    prompt: 'select_account'
});

export const isFirebaseConfigured = () => {
    return !!(firebaseConfig.apiKey && firebaseConfig.apiKey !== 'YOUR_FIREBASE_API_KEY');
};

export default app;
