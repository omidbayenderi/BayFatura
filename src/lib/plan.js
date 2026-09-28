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

/**
 * Returns the localized package name for a stored plan value.
 * @param {string|null|undefined} plan - e.g. 'standard', 'elite', 'premium'
 * @param {string} [lang] - app language code ('en' | 'tr' | ...). Defaults to English.
 * @returns {string}
 */
export const getPlanLabel = (plan, lang = 'en') => {
    const key = PLAN_EN[plan];
    if (!key) return String(plan || 'Free');
    const langMap = PLAN_TRANSLATIONS[lang];
    return langMap && langMap[key] ? langMap[key] : key;
};

/**
 * True when the user has a paid (Elite/Premium) plan.
 * Mirrors AuthContext.isPro but usable outside the context.
 */
export const isPaidPlan = (plan) => ['elite', 'premium'].includes(plan);
