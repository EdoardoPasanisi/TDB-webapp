import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatBlockedAccommodationsMessage,
  selectedAccommodationBlocks,
} from '../lib/services/pensione/accommodationBlocks';
import { DEFAULT_ACCOMMODATIONS } from '../lib/services/pensione/accommodations';
import { sanitizePensioneBlockInput } from '../lib/admin/validation';

const blocks = [
  { key: 'CHALET', startDate: '2026-12-20', endDate: '2026-12-27' },
  { key: 'HOTEL', startDate: '2026-12-24', endDate: '2026-12-24' },
];

test('solo gli alloggi scelti vengono considerati bloccati', () => {
  assert.deepEqual(selectedAccommodationBlocks(blocks, ['BOX']), []);
  assert.deepEqual(selectedAccommodationBlocks(blocks, ['BOX', 'HOTEL']), [blocks[1]]);
  assert.equal(formatBlockedAccommodationsMessage([], DEFAULT_ACCOMMODATIONS), null);
});

test('messaggio con alloggio e periodo', () => {
  const message = formatBlockedAccommodationsMessage(blocks, DEFAULT_ACCOMMODATIONS);
  assert.ok(message?.includes('dal 20/12/2026 al 27/12/2026'));
  assert.ok(message?.includes('il 24/12/2026'));
});

test('blocco per alloggio: richiede almeno un alloggio valido', () => {
  const base = { startDate: '2026-12-20', endDate: '2026-12-21', scope: 'ACCOMMODATIONS' };
  assert.throws(() => sanitizePensioneBlockInput({ ...base, accommodations: [] }));
  assert.throws(() => sanitizePensioneBlockInput({ ...base, accommodations: ['box con spazi'] }));
  const parsed = sanitizePensioneBlockInput({ ...base, accommodations: ['chalet', 'CHALET', 'hotel'] });
  assert.deepEqual(parsed.accommodations, ['CHALET', 'HOTEL']);
  assert.deepEqual(parsed.breeds, []);
});
