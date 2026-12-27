import { describe, it, expect } from 'vitest';
import { validateCustomForm, buildCustomCapture } from '../mobile/www/logic.js';

describe('custom capture form', () => {
  const form = [
    { name: 'assetId', label: 'Asset ID', type: 'text', required: true },
    { name: 'condition', label: 'Condition', type: 'select', options: ['Good', 'Fair', 'Poor'], required: true },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ];

  it('rejects missing required field', () => {
    const err = validateCustomForm(form, { assetId: '', condition: 'Good', notes: '' });
    expect(err).not.toBeNull();
  });

  it('accepts valid values', () => {
    const err = validateCustomForm(form, { assetId: 'A1', condition: 'Good', notes: '' });
    expect(err).toBeNull();
  });

  it('builds a custom capture with data', () => {
    const capture = buildCustomCapture(form, { assetId: 'A1', condition: 'Good', notes: 'ok' });
    expect(capture.type).toBe('custom');
    expect(capture.data.assetId).toBe('A1');
    expect(capture.data.condition).toBe('Good');
    expect(capture.data.notes).toBe('ok');
  });
});