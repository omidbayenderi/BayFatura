/**
 * Plan/package display helpers.
 *
 * Stored values on users/{uid}.plan today:
 *   - 'standard'  → Free tier (DCC shows it as "FREE")
 *   - 'elite'     → Elite (monthly/yearly/granted)
 *   - 'premium'   → legacy alias kept for backwards compatibility
 *
 * These helpers centralize the label so the sidebar, profile page, billing and
 * any future UI all render the same localized package name.
 */

// Normalized label map (English defaults).
const PLAN_EN = {
    standard: 'Free',
    free: 'Free',
    trial: 'Free',
    elite: 'Elite',
    elite_monthly: 'Elite',
    elite_yearly: 'Elite',
    premium: 'Premium',
};

const PLAN_TRANSLATIONS = {
    tr: { Free: 'Ücretsiz', Elite: 'Elite', Premium: 'Premium' },
    de: { Free: 'Kostenlos', Elite: 'Elite', Premium: 'Premium' },
    fr: { Free: 'Gratuit', Elite: 'Elite', Premium: 'Premium' },
    es: { Free: 'Gratis', Elite: 'Elite', Premium: 'Premium' },
    pt: { Free: 'Grátis', Elite: 'Elite', Premium: 'Premium' },
};

export const SUPER_ADMIN_EMAILS = ['support@bayfatura.com', 'support@bayinvoice.com', 'omidbayenderi@gmail.com'];

/**
 * Returns whether an email belongs to a super-admin.
 */
export const isSuperAdmin = (email) => {
    if (!email) return false;
    return SUPER_ADMIN_EMAILS.includes(String(email).trim().toLowerCase());
};

/**
 * Returns whether a given user or role/email qualifies for platform super-admin privileges.
 * Note: Tenant company owners have `role: 'admin'` or `'owner'` on their own account —
 * that is an in-tenant role and must NOT grant platform-level Elite or super-admin access.
 */
export const isAdminUser = (userOrEmail, role) => {
    if (!userOrEmail) return false;
    if (typeof userOrEmail === 'string') {
        return isSuperAdmin(userOrEmail) || role === 'super-admin';
    }
    const email = userOrEmail.email;
    const userRole = userOrEmail.role;
    return isSuperAdmin(email) || userRole === 'super-admin';
};

/**
 * Returns the effective plan for a user.
 * Only platform super-admins always enjoy 'elite' tier access;
 * regular tenant users ('admin' / 'owner' / 'member') use their stored plan ('standard' = Free).
 */
export const getEffectivePlan = (user) => {
    if (!user) return 'standard';
    if (typeof user === 'string') return user;
    if (isAdminUser(user)) {
        return 'elite';
    }
    return user.plan || 'standard';
};

/**
 * Returns the localized package name for a stored plan value or user object.
 * @param {string|object|null|undefined} planOrUser - e.g. 'standard', 'elite', or currentUser object
 * @param {string} [lang] - app language code ('en' | 'tr' | ...). Defaults to English.
 * @returns {string}
 */
export const getPlanLabel = (planOrUser, lang = 'en') => {
    let plan = planOrUser;
    if (planOrUser && typeof planOrUser === 'object') {
        plan = getEffectivePlan(planOrUser);
    }
    const normalized = String(plan || 'standard').toLowerCase();
    const key = PLAN_EN[normalized];
    if (!key) return String(plan || 'Free');
    const langMap = PLAN_TRANSLATIONS[lang];
    return langMap && langMap[key] ? langMap[key] : key;
};

/**
 * True when the user has a paid (Elite/Premium) plan or admin privileges.
 * Mirrors AuthContext.isPro but usable outside the context.
 */
export const isPaidPlan = (userOrPlan) => {
    if (!userOrPlan) return false;
    if (typeof userOrPlan === 'object') {
        if (isAdminUser(userOrPlan)) return true;
        const plan = getEffectivePlan(userOrPlan);
        return ['elite', 'premium', 'elite_monthly', 'elite_yearly'].includes(plan);
    }
    return ['elite', 'premium', 'elite_monthly', 'elite_yearly'].includes(String(userOrPlan).toLowerCase());
};
