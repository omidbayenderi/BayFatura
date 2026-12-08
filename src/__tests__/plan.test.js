import { describe, expect, test } from 'vitest';
import { getEffectivePlan, getPlanLabel, isAdminUser, isPaidPlan, isSuperAdmin } from '../lib/plan';

describe('Plan & privilege helpers', () => {
    test('regular newly registered tenant admin stays on Free (standard) plan', () => {
        const regularUser = {
            uid: 'user-1',
            email: 'newuser@example.com',
            role: 'admin',
            plan: 'standard',
        };

        expect(isSuperAdmin(regularUser.email)).toBe(false);
        expect(isAdminUser(regularUser)).toBe(false);
        expect(getEffectivePlan(regularUser)).toBe('standard');
        expect(isPaidPlan(regularUser)).toBe(false);
        expect(getPlanLabel(regularUser, 'tr')).toBe('Ücretsiz');
        expect(getPlanLabel(regularUser, 'en')).toBe('Free');
    });

    test('regular user with owner role and no paid plan is not Elite', () => {
        const ownerUser = {
            email: 'owner@example.com',
            role: 'owner',
            plan: 'standard',
        };

        expect(isAdminUser(ownerUser)).toBe(false);
        expect(getEffectivePlan(ownerUser)).toBe('standard');
        expect(isPaidPlan(ownerUser)).toBe(false);
    });

    test('paid Elite user has Elite plan and paid status', () => {
        const eliteUser = {
            email: 'paid@example.com',
            role: 'admin',
            plan: 'elite',
            subscriptionType: 'subscription',
        };

        expect(getEffectivePlan(eliteUser)).toBe('elite');
        expect(isPaidPlan(eliteUser)).toBe(true);
        expect(getPlanLabel(eliteUser, 'tr')).toBe('Elite');
    });

    test('super-admin always receives Elite access regardless of stored plan', () => {
        const superAdmin = {
            email: 'omidbayenderi@gmail.com',
            role: 'admin',
            plan: 'standard',
        };

        expect(isSuperAdmin(superAdmin.email)).toBe(true);
        expect(isAdminUser(superAdmin)).toBe(true);
        expect(getEffectivePlan(superAdmin)).toBe('elite');
        expect(isPaidPlan(superAdmin)).toBe(true);
    });
});
