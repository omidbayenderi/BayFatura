import { describe, test, expect, vi } from 'vitest';
import React from 'react';

vi.mock('../lib/logger', () => ({
  logger: { error: vi.fn() },
}));

import ErrorBoundary from '../components/ErrorBoundary';

describe('ErrorBoundary', () => {
  test('exports a class component', () => {
    expect(ErrorBoundary).toBeDefined();
    expect(typeof ErrorBoundary).toBe('function');
  });

  test('getDerivedStateFromError returns hasError state', () => {
    const state = ErrorBoundary.getDerivedStateFromError(new Error('test'));
    expect(state.hasError).toBe(true);
    expect(state.error).toBeDefined();
    expect(state.error.message).toBe('test');
  });
});
