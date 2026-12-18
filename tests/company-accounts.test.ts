import test from 'node:test';
import assert from 'node:assert/strict';

import { getMissingRequiredCustomerBookingFields } from '../lib/bookings/customerBookingRequirements';
import { buildRequiredOwnerMissing } from '../lib/admin/requirements';
import { sanitizeAdminAccountPatch, sanitizeCreateUserInput, sanitizeProfilePatch } from '../lib/admin/validation';
import { guestDogDefaultName, newGuestDogId } from '../lib/bookings/guestDogTypes';
import type { Profile } from '../types/profile';

test('le aziende prenotano senza dati anagrafici né documento', () => {
  assert.deepEqual(getMissingRequiredCustomerBookingFields({ account_type: 'COMPANY' }), []);
  // Un privato con gli stessi dati vuoti resta bloccato.
  assert.ok(getMissingRequiredCustomerBookingFields({ account_type: 'PRIVATE' }).length > 0);
  assert.ok(getMissingRequiredCustomerBookingFields({}).length > 0);
});

test('gestionale: per le aziende mancano solo ragione sociale ed email', () => {
  const company = { account_type: 'COMPANY', first_name: 'Bliss Corporation Srl', email: 'a@b.it' } as Profile;
  assert.deepEqual(buildRequiredOwnerMissing(company), []);
  assert.deepEqual(buildRequiredOwnerMissing({ account_type: 'COMPANY' } as Profile), ['Ragione sociale', 'Email']);
});

test('tipo account e P.IVA: solo dal gestionale', () => {
  assert.deepEqual(sanitizeAdminAccountPatch({ account_type: 'company', vat_number: '113 772 11005' }), {
    account_type: 'COMPANY',
    vat_number: '11377211005',
  });
  assert.throws(() => sanitizeAdminAccountPatch({ account_type: 'ALTRO' }));

  // Il PATCH profilo lato cliente li ignora.
  const patch = sanitizeProfilePatch({ first_name: 'Mario', account_type: 'COMPANY', vat_number: '123' });
  assert.equal('account_type' in patch, false);
  assert.equal('vat_number' in patch, false);

  const created = sanitizeCreateUserInput({
    email: 'federica@example.it',
    first_name: 'Bliss Corporation Srl',
    account_type: 'COMPANY',
    vat_number: '11377211005',
  });
  assert.equal(created.profile.account_type, 'COMPANY');
  assert.equal(created.profile.vat_number, '11377211005');
});

test('cani ospite: id UUID v4 e nome di default', () => {
  const id = newGuestDogId();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(guestDogDefaultName(0), 'Cane 1');
});
