import { describe, expect, test, vi } from 'vitest';
import { shouldUseRedirectForWebAuth } from '../lib/webAuthFlow';

vi.mock('firebase/app', () => ({ initializeApp: vi.fn(() => ({})) }));
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: vi.fn(function () { return { setCustomParameters: vi.fn() }; }),
  OAuthProvider: vi.fn(function () { return { addScope: vi.fn(), setCustomParameters: vi.fn() }; }),
  indexedDBLocalPersistence: {},
  browserLocalPersistence: {},
  browserSessionPersistence: {},
  initializeAuth: vi.fn(() => ({})),
  browserPopupRedirectResolver: {},
}));
vi.mock('firebase/firestore', () => ({
  initializeFirestore: vi.fn(() => ({})),
  getFirestore: vi.fn(() => ({})),
  persistentLocalCache: vi.fn(() => ({})),
  persistentMultipleTabManager: vi.fn(() => ({})),
}));
vi.mock('firebase/storage', () => ({ getStorage: vi.fn(() => ({})) }));
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(() => ({})) }));

import { resolveFirebaseAuthDomain } from '../lib/firebase';

describe('shouldUseRedirectForWebAuth', () => {
  test('keeps popup for Safari on macOS', () => {
    expect(shouldUseRedirectForWebAuth('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15')).toBe(false);
  });

  test('keeps popup for Chrome on macOS', () => {
    expect(shouldUseRedirectForWebAuth('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36')).toBe(false);
  });

  test('uses redirect for iOS WebKit browsers', () => {
    expect(shouldUseRedirectForWebAuth('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1')).toBe(true);
  });
});

describe('resolveFirebaseAuthDomain', () => {
  test('uses same-origin first-party host in production to prevent Safari ITP blocks', () => {
    expect(resolveFirebaseAuthDomain({
      authDomain: 'bayfatura.com',
      projectId: 'bayfatura-app',
      appEnv: 'production',
      hostname: 'bayinvoice.com',
    })).toBe('bayinvoice.com');
  });

  test('falls back to firebaseapp.com on preview or localhost hosts in non-prod', () => {
    expect(resolveFirebaseAuthDomain({
      authDomain: 'bayfatura.com',
      projectId: 'bayfatura-staging',
      appEnv: 'staging',
      hostname: 'bayfatura-staging--preview-pr-1.web.app',
    })).toBe('bayfatura-staging.firebaseapp.com');
  });
});
