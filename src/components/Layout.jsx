import React, { useState } from 'react';
import Sidebar from './Sidebar';
import MobileBottomNav from './MobileBottomNav';
import { Outlet, useNavigate } from 'react-router-dom';
import { Menu, LogOut, User, Bell, WifiOff, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { usePanel } from '../context/PanelContext';
import { useInvoice } from '../context/InvoiceContext';
import { getDb } from '../lib/firebase';
import { collection, query, onSnapshot, where } from 'firebase/firestore';
import Toast from './Toast';
import { AnimatePresence } from 'framer-motion';
import OnboardingWizard from './OnboardingWizard';
import { BRAND_CONFIG } from '../config/brand';

const Layout = () => {
    const { toast, setToast, showToast } = usePanel();
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const navigate = useNavigate();
    const { currentUser } = useAuth();
    const { companyProfile, loading: invoiceLoading, isOnline, pendingSyncCount, syncPendingOfflineDocs } = useInvoice();
    const { t } = useLanguage();
    const [showOnboarding, setShowOnboarding] = useState(false);
    const [hasClosedOnboarding, setHasClosedOnboarding] = useState(false);
    const prevPendingRef = React.useRef(pendingSyncCount);

    React.useEffect(() => {
        if (prevPendingRef.current > 0 && pendingSyncCount === 0 && isOnline) {
            showToast(t('offlineSyncedSuccess'), 'success');
        }
        prevPendingRef.current = pendingSyncCount;
    }, [pendingSyncCount, isOnline, showToast, t]);

    React.useEffect(() => {
        // Show onboarding if the user has no company name and onboarding is not marked complete
        // and they haven't already closed it in this session.
        if (!invoiceLoading && currentUser && !companyProfile?.companyName && companyProfile?.onboardingCompleted !== true && !hasClosedOnboarding) {
            setShowOnboarding(true);
        } else {
            setShowOnboarding(false);
        }
    }, [invoiceLoading, currentUser, companyProfile, hasClosedOnboarding]);

    const [unreadCount, setUnreadCount] = useState(0);

    React.useEffect(() => {
        if (!currentUser) {
            setUnreadCount(0);
            return;
        }

        const db = getDb(currentUser._db);
        const notifsRef = collection(db, 'users', currentUser.uid, 'notifications');
        const q = query(notifsRef, where('read', '==', false));

        const unsubscribe = onSnapshot(q, (snapshot) => {
            setUnreadCount(snapshot.size);
        }, (error) => {
            console.error("Notifications listener error:", error);
        });

        return () => unsubscribe();
    }, [currentUser]);

    return (
        <div className="modern-layout">
            <AnimatePresence>
                {toast && (
                    <Toast 
                        message={toast.message} 
                        type={toast.type} 
                        onClose={() => setToast(null)} 
                    />
                )}
            </AnimatePresence>

            {showOnboarding && (
                <OnboardingWizard onComplete={() => {
                    setHasClosedOnboarding(true);
                    setShowOnboarding(false);
                }} />
            )}

            <div className={`sidebar-overlay ${sidebarOpen ? 'open' : ''}`} onClick={() => setSidebarOpen(false)}></div>

            <Sidebar isOpen={sidebarOpen} closeSidebar={() => setSidebarOpen(false)} />

            <main className="main-content">
                <header className="mobile-header no-print" style={{ zIndex: 1000, justifyContent: 'flex-start', gap: '16px' }}>
                    <div className="mobile-logo" style={{ cursor: 'pointer' }} onClick={() => navigate('/dashboard')}>
                        <img src="/logo-panel.png" alt={`${BRAND_CONFIG.name} Logo`} style={{ height: '36px', width: 'auto', filter: 'drop-shadow(0 2px 8px rgba(79, 70, 229, 0.25))' }} />
                    </div>

                    <div style={{ flex: 1 }}></div>

                    {currentUser && (
                        <div className="user-actions" style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                            {/* Notification Bell */}
                            <div
                                onClick={() => navigate('/notifications')}
                                style={{ position: 'relative', cursor: 'pointer', padding: '8px' }}
                            >
                                <Bell size={20} color="#64748b" />
                                {unreadCount > 0 && (
                                    <span 
                                        className="notification-dot"
                                        style={{
                                            position: 'absolute', top: '0', right: '0',
                                            background: '#ef4444', color: 'white',
                                            borderRadius: '50%', width: '16px', height: '16px',
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            fontSize: '10px', fontWeight: 'bold'
                                        }}
                                    >
                                        {unreadCount}
                                    </span>
                                )}
                            </div>

                            <div 
                                className="user-info" 
                                onClick={() => navigate('/settings/profile')}
                                style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem', color: '#64748b' }}
                            >
                                {currentUser?.avatar || currentUser?.photoURL ? (
                                    <img src={currentUser.avatar || currentUser.photoURL} alt="Avatar" style={{ width: '24px', height: '24px', borderRadius: '50%', objectFit: 'cover' }} />
                                ) : (
                                    <User size={18} />
                                )}
                                <span className="hide-mobile">{currentUser.name}</span>
                            </div>

                        </div>
                    )}
                </header>

                <div className="content-wrapper">
                    {(!isOnline || pendingSyncCount > 0) && (
                        <div
                            className="no-print"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '12px',
                                padding: '10px 14px',
                                marginBottom: '14px',
                                borderRadius: '10px',
                                background: !isOnline ? 'rgba(245, 158, 11, 0.14)' : 'rgba(59, 130, 246, 0.14)',
                                border: !isOnline ? '1px solid rgba(245, 158, 11, 0.35)' : '1px solid rgba(59, 130, 246, 0.35)',
                                color: !isOnline ? '#fbbf24' : '#60a5fa',
                                fontSize: '0.84rem',
                                fontWeight: 500,
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                {!isOnline ? <WifiOff size={16} /> : <RefreshCw size={16} className="animate-spin" />}
                                <span>
                                    {!isOnline
                                        ? t('offlineBanner')
                                        : `${t('pendingSyncBadge')} (${pendingSyncCount})`}
                                </span>
                            </div>
                            {isOnline && pendingSyncCount > 0 && (
                                <button
                                    type="button"
                                    onClick={() => syncPendingOfflineDocs()}
                                    className="secondary-btn"
                                    style={{ padding: '4px 10px', fontSize: '0.78rem' }}
                                >
                                    {t('syncNow')}
                                </button>
                            )}
                        </div>
                    )}
                    <Outlet />
                </div>
            </main>

            <MobileBottomNav onOpenMenu={() => setSidebarOpen(true)} />
        </div>
    );
};

export default Layout;
