import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { auth, db, getDb, getEuDb, getDbIdForCountry, isFirebaseConfigured, googleProvider, microsoftProvider } from '../lib/firebase';
import { isSuperAdmin, isAdminUser, getEffectivePlan, isPaidPlan } from '../lib/plan';
import {
    onAuthStateChanged,
    signInWithEmailAndPassword,
    signOut,
    signInWithPopup,
    signInWithRedirect,
    getRedirectResult,
    signInWithCredential,
    createUserWithEmailAndPassword,
    GoogleAuthProvider,
    signInAnonymously,
    updateProfile as firebaseUpdateProfile,
    updatePassword,
    sendPasswordResetEmail,
    fetchSignInMethodsForEmail,
    EmailAuthProvider,
    reauthenticateWithCredential,
    deleteUser
} from 'firebase/auth';
import { doc, getDoc, setDoc, deleteDoc } from 'firebase/firestore';
import { isNativePlatform } from '../lib/platform';
import { nativeSignInWithGoogle, isNativeAuthAvailable, NativeAuthError } from '../lib/nativeAuth';
import { setUserId as setCrashlyticsUserId } from '../lib/nativeCrashlytics';
import {
    saveAuthRedirectError,
    markAuthRedirectPending,
    consumeAuthRedirectPending,
} from '../lib/authRedirect';
import { getSocialAuthErrorMessage, isExpectedSocialAuthSetupError } from '../lib/authErrors';
import { shouldUseRedirectForWebAuth } from '../lib/webAuthFlow';

const AuthContext = createContext();

const getCachedUserDb = (uid) => {
    if (typeof window === 'undefined' || !uid) return null;
    return localStorage.getItem(`bayfatura_user_db_${uid}`);
};

const cacheUserDb = (uid, dbId) => {
    if (typeof window === 'undefined' || !uid || !dbId) return;
    localStorage.setItem(`bayfatura_user_db_${uid}`, dbId);
};

const shouldFallbackToRedirect = (err) => {
    const code = err?.code || '';
    return [
        'auth/cancelled-popup-request',
        'auth/operation-not-supported-in-this-environment',
        'auth/popup-blocked',
        'auth/popup-closed-by-user',
        'auth/web-storage-unsupported',
    ].includes(code);
};

const withTimeout = (promise, ms = 4000) => {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Operation timed out')), ms);
        }),
    ]).finally(() => clearTimeout(timer));
};

const signInWithWebProvider = async (provider, label) => {
    try {
        if (shouldUseRedirectForWebAuth()) {
            console.info(`[Auth] ${label} using redirect login for Safari/WebKit compatibility.`);
            markAuthRedirectPending();
            await signInWithRedirect(auth, provider);
            return { success: true, redirecting: true };
        }

        const result = await signInWithPopup(auth, provider);
        return { success: true, user: result.user };
    } catch (popupErr) {
        const code = popupErr?.code || '';
        if (!isExpectedSocialAuthSetupError(popupErr)) {
            console.warn(`[Auth] ${label} popup login failed:`, { code, message: popupErr?.message });
        }

        if (!shouldFallbackToRedirect(popupErr)) {
            throw popupErr;
        }

        markAuthRedirectPending();
        await signInWithRedirect(auth, provider);
        return { success: true, redirecting: true };
    }
};

export const AuthProvider = ({ children }) => {
    const [currentUser, setCurrentUser] = useState(null);
    const [loading, setLoading] = useState(true);
    const [authRedirectError, setAuthRedirectError] = useState('');
    const clearAuthRedirectError = useCallback(() => setAuthRedirectError(''), []);
    const useFirebase = isFirebaseConfigured();

    const syncFirebaseUser = useCallback(async (user) => {
        if (!user) {
            setCurrentUser(null);
            return null;
        }

        try {
            // First read from global DB to discover which DB this user belongs to
            const globalUserRef = doc(db, 'users', user.uid);
            const globalUserDoc = await getDoc(globalUserRef);
            let assignedDbId = globalUserDoc.exists()
                ? globalUserDoc.data()?._db || null
                : getCachedUserDb(user.uid);

            // If still unresolved (e.g. browser storage was cleared and global doc missing),
            // inspect the EU database directly before defaulting to prevent creating duplicate empty profiles
            if (!assignedDbId) {
                try {
                    const euDb = getEuDb();
                    const euDoc = await withTimeout(getDoc(doc(euDb, 'users', user.uid)), 4000);
                    if (euDoc.exists()) {
                        assignedDbId = 'bayfatura-eu';
                    }
                } catch (euLookupErr) {
                    console.warn("[Auth] EU db pre-lookup skipped:", euLookupErr?.message);
                }
            }

            if (assignedDbId) {
                cacheUserDb(user.uid, assignedDbId);
            }
            const userDb = getDb(assignedDbId);
            const userRef = assignedDbId ? doc(userDb, 'users', user.uid) : globalUserRef;
            const userDoc = assignedDbId ? await getDoc(userRef) : globalUserDoc;

            const isSuper = isSuperAdmin(user.email);

            if (userDoc.exists()) {
                const data = userDoc.data();
                const isAdmin = isSuper;
                let updates = {};
                if (!data.email && user.email) {
                    updates = { ...updates, email: user.email };
                }

                // Gmail/Google hesabında profil resmi varsa ve kullanıcı hiç
                // avatar yüklememişse, auth fotoğrafını varsayılan avatar
                // olarak geriye doldur (yalnızca bir kez, doc'a yazılır).
                const storedAvatar = data.avatar || data.photoURL || '';
                if (!storedAvatar && user.photoURL) {
                    updates = { ...updates, avatar: user.photoURL };
                }

                // Süreli verilen Elite plan dolmuşsa otomatik düşür (SADECE normal kullanıcılar için; Super-Admin asla düşürülmez!)
                if (
                    !isAdmin &&
                    data.subscriptionType === 'granted' &&
                    data.planExpiresAt &&
                    new Date(data.planExpiresAt) < new Date()
                ) {
                    updates = {
                        ...updates,
                        plan: 'standard',
                        subscriptionType: null,
                        planExpiresAt: null,
                        planDowngradedAt: new Date().toISOString(),
                    };
                }

                // Super-admin kullanıcılar için plan güvencesi (Elite ve Lifetime):
                if (isAdmin) {
                    if (data.plan !== 'elite') {
                        updates.plan = 'elite';
                    }
                    if (isSuper && data.role !== 'admin') {
                        updates.role = 'admin';
                    }
                    if (!data.subscriptionType || data.subscriptionType === 'granted') {
                        updates.subscriptionType = 'lifetime';
                    }
                }

                const effectivePlan = isAdmin ? 'elite' : (updates.plan || data.plan || 'standard');
                const appUser = {
                    uid: user.uid,
                    email: user.email,
                    ...data,
                    ...updates,
                    plan: effectivePlan,
                    role: isSuper ? 'admin' : (data.role || 'admin'),
                    photoURL: user.photoURL || data.photoURL || ''
                };

                if (Object.keys(updates).length > 0) {
                    try {
                        await setDoc(userRef, updates, { merge: true });
                    } catch (updateErr) {
                        console.warn("[Auth] Failed to persist admin plan updates to Firestore (safe to ignore if rules block non-super-admin):", updateErr?.message);
                    }
                }
                setCurrentUser(appUser);
                return appUser;
            }

            const isInitialAdmin = isSuper;
            const initialData = {
                name: user.isAnonymous ? 'Demo User' : (user.displayName || 'User'),
                email: user.email || 'guest@bayfatura.com',
                avatar: user.photoURL || '',
                plan: isInitialAdmin ? 'elite' : 'standard',
                role: 'admin',
                tenantId: user.uid,
                createdAt: new Date().toISOString(),
                _db: assignedDbId || '(default)'
            };
            await setDoc(userRef, initialData);
            cacheUserDb(user.uid, initialData._db);
            const appUser = { uid: user.uid, ...initialData };
            setCurrentUser(appUser);
            return appUser;
        } catch (err) {
            console.error("Auth sync error:", err);
            const isFallbackAdmin = isSuperAdmin(user.email);
            const fallbackUser = {
                uid: user.uid,
                email: user.email || 'guest@bayfatura.com',
                name: user.displayName || 'User',
                photoURL: user.photoURL || '',
                avatar: user.photoURL || '',
                role: 'admin',
                tenantId: user.uid,
                plan: isFallbackAdmin ? 'elite' : 'standard',
                _db: getCachedUserDb(user.uid) || '(default)'
            };
            setCurrentUser(fallbackUser);
            return fallbackUser;
        } finally {
            setCrashlyticsUserId(user.uid);
        }
    }, []);

    useEffect(() => {
        if (!useFirebase) {
            setCurrentUser({ uid: 'demo-1', email: 'demo@bayfatura.com', role: 'admin', tenantId: 'demo-1', plan: 'elite' });
            setLoading(false);
            return;
        }

        let isMounted = true;
        let redirectSettled = false;
        let authSettled = false;

        const maybeFinishLoading = () => {
            if (isMounted && redirectSettled && authSettled) {
                setLoading(false);
            }
        };

        // Handle redirect result (crucial for Safari & redirect flows)
        getRedirectResult(auth)
            .then(async (result) => {
                const hadPendingRedirect = consumeAuthRedirectPending();
                if (result?.user) {
                    console.log("Redirect login successful:", result.user.email);
                    await syncFirebaseUser(result.user);
                } else if (hadPendingRedirect && !auth.currentUser) {
                    const msg = 'Social sign-in could not complete in this mobile browser (storage/cookies blocked). Please allow cookies or sign in with email and password.';
                    saveAuthRedirectError({ message: msg });
                    if (isMounted) setAuthRedirectError(msg);
                }
            })
            .catch((error) => {
                consumeAuthRedirectPending();
                console.error("Redirect login callback error:", error);
                saveAuthRedirectError(error);
                if (isMounted) {
                    setAuthRedirectError(getSocialAuthErrorMessage('Social', error));
                }
            })
            .finally(() => {
                redirectSettled = true;
                maybeFinishLoading();
            });
        
        const unsubscribe = onAuthStateChanged(auth, async (user) => {
            if (user) {
                await syncFirebaseUser(user);
            } else {
                setCurrentUser(null);
            }
            authSettled = true;
            maybeFinishLoading();
        });

        return () => {
            isMounted = false;
            unsubscribe();
        };
    }, [syncFirebaseUser, useFirebase]);

    const login = async (e, p) => {
        try {
            const cleanEmail = String(e || '').trim();
            const cred = await signInWithEmailAndPassword(auth, cleanEmail, p);
            const appUser = await syncFirebaseUser(cred.user);
            return { success: true, appUser };
        } catch (err) {
            const errCode = err?.code || '';
            const errMsg = err?.message || 'Login failed.';
            console.error("[Auth] Email login error:", { code: errCode, message: errMsg });
            // Platform-agnostic error messages
            if (errCode === 'auth/invalid-credential' || errCode === 'auth/user-not-found' || errCode === 'auth/wrong-password') {
                throw new Error('Invalid email or password.');
            }
            if (errCode === 'auth/too-many-requests') {
                throw new Error('Too many attempts. Please try again later.');
            }
            if (errCode === 'auth/user-disabled') {
                throw new Error('This account has been disabled.');
            }
            if (errCode === 'auth/invalid-email') {
                throw new Error('Invalid email address.');
            }
            if (errCode === 'auth/network-request-failed') {
                throw new Error('Network error. Check your connection.');
            }
            throw new Error(errMsg);
        }
    };

    const resetPassword = async (email) => {
        const cleanEmail = String(email || '').trim();
        if (!cleanEmail) {
            return { success: false, error: 'Email address is required.' };
        }

        try {
            const signInMethods = await fetchSignInMethodsForEmail(auth, cleanEmail);
            if (signInMethods.length > 0 && !signInMethods.includes('password')) {
                return { success: false, messageKey: 'resetPasswordSocialOnly' };
            }
            if (signInMethods.length === 0) {
                return { success: false, messageKey: 'resetPasswordNoPasswordAccount' };
            }

            await sendPasswordResetEmail(auth, cleanEmail);
            return { success: true };
        } catch (err) {
            const errCode = err?.code || '';
            const errMsg = err?.message || 'Password reset failed.';
            console.error("[Auth] Password reset error:", { code: errCode, message: errMsg });

            if (errCode === 'auth/user-not-found') {
                return { success: false, messageKey: 'resetPasswordNoPasswordAccount' };
            }
            if (errCode === 'auth/invalid-email') {
                return { success: false, error: 'Invalid email address.' };
            }
            if (errCode === 'auth/too-many-requests') {
                return { success: false, error: 'Too many attempts. Please try again later.' };
            }
            if (errCode === 'auth/network-request-failed') {
                return { success: false, error: 'Network error. Check your connection.' };
            }
            return { success: false, error: errMsg };
        }
    };
    
    const register = async (userData) => {
        try {
            const cleanEmail = String(userData?.email || '').trim();
            const cleanName = String(userData?.name || 'User').trim() || 'User';
            const cleanCompany = String(userData?.companyName || '').trim();
            const { user } = await createUserWithEmailAndPassword(auth, cleanEmail, userData.password);
            
            const userCountry = userData.country || '';
            const assignedDbId = getDbIdForCountry(userCountry);
            const userDb = getDb(assignedDbId);
            const userRef = doc(userDb, 'users', user.uid);

            const initialData = {
                name: cleanName,
                companyName: cleanCompany,
                email: user.email,
                country: userCountry,
                plan: 'standard',
                role: 'admin',
                tenantId: user.uid,
                createdAt: new Date().toISOString(),
                // DB assignment — never changes after registration
                _db: assignedDbId,
            };

            // Avoid race condition with onUserCreated trigger or onAuthStateChanged
            const existingSnap = await getDoc(userRef).catch(() => null);
            if (existingSnap && existingSnap.exists()) {
                await setDoc(userRef, {
                    name: cleanName,
                    companyName: cleanCompany,
                    ...(userCountry ? { country: userCountry } : {}),
                }, { merge: true });
            } else {
                try {
                    await setDoc(userRef, initialData);
                } catch (writeErr) {
                    if (writeErr?.code === 'permission-denied') {
                        await setDoc(userRef, {
                            name: cleanName,
                            companyName: cleanCompany,
                            ...(userCountry ? { country: userCountry } : {}),
                        }, { merge: true });
                    } else {
                        throw writeErr;
                    }
                }
            }

            cacheUserDb(user.uid, assignedDbId);
            // Also write a routing pointer in global DB if user is EU
            if (assignedDbId !== '(default)') {
                await setDoc(doc(db, 'users', user.uid), { _db: assignedDbId, _routingOnly: true }).catch(() => {});
            }
            await firebaseUpdateProfile(user, { displayName: cleanName }).catch(() => {});
            const appUser = await syncFirebaseUser(user);
            
            return { success: true, appUser };
        } catch (err) {
            const errCode = err?.code || '';
            console.error("Register error:", { code: errCode, message: err?.message });
            if (errCode === 'auth/email-already-in-use') {
                return { success: false, error: 'This email address is already registered.' };
            }
            if (errCode === 'auth/weak-password') {
                return { success: false, error: 'Password must be at least 6 characters.' };
            }
            if (errCode === 'auth/invalid-email') {
                return { success: false, error: 'Invalid email address.' };
            }
            if (errCode === 'auth/network-request-failed') {
                return { success: false, error: 'Network error. Check your connection.' };
            }
            return { success: false, error: err?.message || 'Registration failed.' };
        }
    };
    
    const logout = () => signOut(auth);
    const signInWithGoogle = async () => {
        try {
            const isNative = isNativeAuthAvailable();
            if (isNative) {
                try {
                    const result = await nativeSignInWithGoogle();
                    if (result?.credential?.idToken) {
                        const credential = GoogleAuthProvider.credential(result.credential.idToken);
                        const cred = await signInWithCredential(auth, credential);
                        const appUser = await syncFirebaseUser(cred.user);
                        return { success: true, appUser };
                    }
                } catch (nativeErr) {
                    if (nativeErr?.type === NativeAuthError.USER_CANCELLED) {
                        return { success: false, error: 'Sign in was cancelled.' };
                    }
                    if (nativeErr?.type === NativeAuthError.NO_CREDENTIALS) {
                        return { success: false, error: 'No Google account is available on this Android device. Please add a Google account in the emulator/device settings and try again.' };
                    }
                    if (nativeErr?.type === NativeAuthError.CONFIG_ERROR || nativeErr?.type === NativeAuthError.PROVIDER_NOT_ENABLED) {
                        console.warn('[Auth] Native Google not configured:', nativeErr.message);
                        return { success: false, error: 'Google sign-in is not configured for this Android build yet. Please check Firebase SHA-1/SHA-256 and google-services.json.' };
                    }
                    if (
                        nativeErr?.code === 'auth/invalid-credential'
                        || nativeErr?.message?.includes('audience')
                        || nativeErr?.message?.includes('different project')
                    ) {
                        console.warn('[Auth] Native Google project mismatch:', nativeErr.message);
                        return { success: false, error: 'Google sign-in is not configured for this Android build yet. Please rebuild Android with the matching Firebase environment.' };
                    }
                    if (nativeErr?.type === NativeAuthError.UNIMPLEMENTED) {
                        console.warn('[Auth] Native Google plugin unavailable:', nativeErr.message);
                        return { success: false, error: 'Google sign-in is not available in this Android build yet.' };
                    } else {
                        console.warn('[Auth] Native Google login failed:', nativeErr);
                        return { success: false, error: nativeErr?.message || 'Google sign-in failed on Android.' };
                    }
                }
                return { success: false, error: 'Google sign-in did not return a valid credential.' };
            }

            const result = await signInWithWebProvider(googleProvider, 'Google');
            if (result?.user) {
                const appUser = await syncFirebaseUser(result.user);
                return { ...result, appUser };
            }
            return result;
        } catch (err) {
            const errMsg = err?.message || '';
            const errCode = err?.code || '';
            if (isExpectedSocialAuthSetupError(err)) {
                console.info("[Auth] Google login provider is not enabled:", { code: errCode });
            } else {
                console.error("[Auth] Google login error:", { code: errCode, message: errMsg });
            }
            if (errMsg.includes('redirect_uri_mismatch')) {
                console.warn('[Auth] Redirect URI mismatch. Check Firebase Console > Authentication > Authorized domains');
            }
            return { success: false, error: getSocialAuthErrorMessage('Google', err) };
        }
    };
    
    const signInWithMicrosoft = async () => {
        try {
            const isNative = isNativeAuthAvailable();
            if (isNative) {
                return { success: false, error: 'Microsoft sign-in is available on the web build first. Please use Google or email/password on Android for now.' };
            }

            const result = await signInWithWebProvider(microsoftProvider, 'Microsoft');
            if (result?.user) {
                const appUser = await syncFirebaseUser(result.user);
                return { ...result, appUser };
            }
            return result;
        } catch (err) {
            const errMsg = err?.message || '';
            const errCode = err?.code || '';
            if (isExpectedSocialAuthSetupError(err)) {
                console.info("[Auth] Microsoft login provider is not enabled:", { code: errCode });
            } else {
                console.error("[Auth] Microsoft login error:", { code: errCode, message: errMsg });
            }
            return { success: false, error: getSocialAuthErrorMessage('Microsoft', err) };
        }
    };
    const signInAsDemo = async () => {
        try {
            const { user } = await signInAnonymously(auth);
            await setDoc(doc(db, 'users', user.uid), {
                name: 'Demo User',
                email: 'demo@bayfatura.com',
                plan: 'standard',
                role: 'admin',
                tenantId: user.uid,
                createdAt: new Date().toISOString(),
                _db: '(default)'
            });
            cacheUserDb(user.uid, '(default)');
            return { success: true };
        } catch (err) {
            console.error("Demo login failed:", err.code, err.message);
            return { success: false, error: "Demo login failed. Please try again." };
        }
    };

    const updateUser = async (newData) => {
        if (!currentUser) return { success: false, error: 'No user' };
        try {
            const userDb = getDb(currentUser._db);
            const userRef = doc(userDb, 'users', currentUser.uid);
            const allowedData = {
                name: newData.name || '',
                companyName: newData.companyName || currentUser.companyName || '',
                email: auth.currentUser?.email || currentUser.email || '',
                avatar: newData.avatar || currentUser.avatar || '',
                phone: newData.phone || currentUser.phone || '',
                address: newData.address || currentUser.address || '',
                city: newData.city || currentUser.city || '',
                country: newData.country || currentUser.country || '',
                language: newData.language || currentUser.language || '',
                stripePublicKey: newData.stripePublicKey || '',
                paypalClientId: newData.paypalClientId || ''
            };

            await setDoc(userRef, allowedData, { merge: true });
            
            if (allowedData.name) {
                await firebaseUpdateProfile(auth.currentUser, { displayName: allowedData.name });
            }
            
            setCurrentUser(prev => ({ ...prev, ...allowedData }));
            return { success: true };
        } catch (err) {
            console.error("Update user error:", err);
            return { success: false, error: err.message };
        }
    };

    const changePassword = async (currentPassword, newPassword) => {
        const user = auth.currentUser;
        if (!user) return { success: false, error: 'No user' };
        
        try {
            const credential = EmailAuthProvider.credential(user.email, currentPassword);
            await reauthenticateWithCredential(user, credential);
            await updatePassword(user, newPassword);
            return { success: true };
        } catch (err) {
            console.error("Change password error:", err);
            return { success: false, error: err.message };
        }
    };

    const deleteAccount = async () => {
        const user = auth.currentUser;
        if (!user) return { success: false, error: 'No user' };

        try {
            // Delete user doc first (while still authenticated — rules require auth.uid == userId)
            // onUserDeleted Cloud Function handles cascade deletion of all other collections
            const userDb = getDb(currentUser?._db);
            await deleteDoc(doc(userDb, 'users', user.uid));
            if (currentUser?._db && currentUser._db !== '(default)') {
                await deleteDoc(doc(db, 'users', user.uid));
            }
            
            await deleteUser(user);
            return { success: true };
        } catch (err) {
            console.error("Delete account error:", err);
            return { success: false, error: err.message };
        }
    };

    return (
        <AuthContext.Provider value={{
            currentUser, loading, authRedirectError, clearAuthRedirectError,
            login, register, logout, signInWithGoogle, signInWithMicrosoft, signInAsDemo,
            resetPassword, updateUser, changePassword, deleteAccount,
            isAuthenticated: !!currentUser,
            isPro: isPaidPlan(currentUser)
        }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => useContext(AuthContext);
