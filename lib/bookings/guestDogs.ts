// Cani "ospite" delle aziende (vedi migration 20261218000000_company_accounts.sql).
//
// Un'azienda prenota senza registrare i cani: per ogni cane della prenotazione il client
// genera un id (UUID) e manda nome/specie/taglia facoltativi. Il server crea (o aggiorna)
// una riga `dogs` con is_guest = true di proprietà dell'azienda, così prezzi, booking_dogs,
// gestionale e storico funzionano esattamente come per i cani registrati.
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import type { DogSize } from '@/data/dogBreeds';
import { MAX_GUEST_DOGS, guestDogDefaultName, type GuestDogInput } from '@/lib/bookings/guestDogTypes';

export type { GuestDogInput } from '@/lib/bookings/guestDogTypes';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DOG_SIZES = new Set<DogSize>(['toy', 'piccola', 'media', 'grande', 'gigante']);

export class GuestDogsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'GuestDogsError';
    this.status = status;
  }
}

/** Valida l'elenco cani ospite del payload. null = payload non valido. */
export function parseGuestDogs(value: unknown): GuestDogInput[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_GUEST_DOGS) return null;

  const seen = new Set<string>();
  const out: GuestDogInput[] = [];

  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
    const raw = entry as Record<string, unknown>;

    const id = String(raw.id ?? '').trim();
    if (!UUID_PATTERN.test(id) || seen.has(id)) return null;
    seen.add(id);

    const species = raw.species == null || raw.species === '' ? 'DOG' : String(raw.species);
    if (species !== 'DOG' && species !== 'CAT') return null;

    const sizeRaw = raw.size_category == null ? '' : String(raw.size_category).trim();
    if (sizeRaw && !DOG_SIZES.has(sizeRaw as DogSize)) return null;

    const name = String(raw.name ?? '').trim().slice(0, 80);

    out.push({
      id,
      name: name || null,
      species,
      size_category: sizeRaw ? (sizeRaw as DogSize) : null,
    });
  }

  return out;
}

/** true se l'utente è un'azienda (profiles.account_type = COMPANY). */
export async function isCompanyUser(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('account_type')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new GuestDogsError('Impossibile verificare il profilo.', 500);
  return (data as { account_type?: string | null } | null)?.account_type === 'COMPANY';
}

/**
 * Crea i cani ospite nuovi e aggiorna quelli già esistenti dell'azienda.
 * Ritorna gli id creati in questa chiamata (per il rollback in caso di errore).
 * Un id che appartiene a un cane non ospite o di un altro utente è rifiutato.
 */
export async function upsertGuestDogs(userId: string, guests: GuestDogInput[]): Promise<string[]> {
  const ids = guests.map((guest) => guest.id);

  const { data: existing, error: existingError } = await supabaseAdmin
    .from('dogs')
    .select('id, owner_id, is_guest, name')
    .in('id', ids);

  if (existingError) throw new GuestDogsError('Errore verificando i cani della prenotazione.', 500);

  const existingById = new Map(
    ((existing ?? []) as Array<{ id: string; owner_id: string; is_guest: boolean | null; name: string }>).map(
      (row) => [row.id, row]
    )
  );

  for (const row of existingById.values()) {
    if (row.owner_id !== userId || row.is_guest !== true) {
      throw new GuestDogsError('Uno o più cani della prenotazione non sono validi.');
    }
  }

  const toInsert = guests
    .map((guest, index) => ({ guest, index }))
    .filter(({ guest }) => !existingById.has(guest.id))
    .map(({ guest, index }) => ({
      id: guest.id,
      owner_id: userId,
      name: guest.name ?? guestDogDefaultName(index),
      species: guest.species,
      size_category: guest.size_category,
      is_guest: true,
      is_active: true,
      // Scheda pubblica non serve per un cane ospite.
      is_public: false,
    }));

  if (toInsert.length > 0) {
    const { error: insertError } = await supabaseAdmin.from('dogs').insert(toInsert);
    if (insertError) throw new GuestDogsError('Non siamo riusciti a registrare i cani della prenotazione.', 500);
  }

  // Aggiorna i cani già esistenti (modifica prenotazione). Il nome si sovrascrive solo se
  // indicato: un nome lasciato vuoto non cancella quello eventualmente messo dallo staff.
  for (const guest of guests) {
    if (!existingById.has(guest.id)) continue;
    const patch: Record<string, unknown> = {
      species: guest.species,
      size_category: guest.size_category,
      is_active: true,
    };
    if (guest.name) patch.name = guest.name;
    const { error: updateError } = await supabaseAdmin
      .from('dogs')
      .update(patch)
      .eq('id', guest.id)
      .eq('owner_id', userId)
      .eq('is_guest', true);
    if (updateError) throw new GuestDogsError('Non siamo riusciti ad aggiornare i cani della prenotazione.', 500);
  }

  return toInsert.map((row) => row.id);
}

/**
 * Elimina i cani ospite indicati che non sono più usati da nessuna prenotazione
 * (rollback di un salvataggio fallito, o cani tolti modificando una prenotazione).
 * Attenzione: bookings.dog_id ha ON DELETE CASCADE, quindi un cane ancora referenziato
 * non va MAI eliminato.
 */
export async function deleteUnusedGuestDogs(userId: string, dogIds: string[]): Promise<void> {
  const ids = Array.from(new Set(dogIds.filter(Boolean)));
  if (ids.length === 0) return;

  const [bookingDogsRes, bookingsRes, slotRes, slotLegacyRes] = await Promise.all([
    supabaseAdmin.from('booking_dogs').select('dog_id').in('dog_id', ids),
    supabaseAdmin.from('bookings').select('dog_id').in('dog_id', ids),
    supabaseAdmin.from('service_slot_bookings').select('dog_id').in('dog_id', ids),
    supabaseAdmin.from('service_slot_bookings').select('dog_ids').overlaps('dog_ids', ids),
  ]);

  if (bookingDogsRes.error || bookingsRes.error || slotRes.error || slotLegacyRes.error) {
    // Nel dubbio non eliminiamo nulla: un cane ospite in più non fa danni.
    console.error('Guest dogs cleanup check failed', {
      bookingDogs: bookingDogsRes.error,
      bookings: bookingsRes.error,
      slots: slotRes.error,
      slotsLegacy: slotLegacyRes.error,
    });
    return;
  }

  const used = new Set<string>();
  for (const row of (bookingDogsRes.data ?? []) as Array<{ dog_id: string | null }>) if (row.dog_id) used.add(row.dog_id);
  for (const row of (bookingsRes.data ?? []) as Array<{ dog_id: string | null }>) if (row.dog_id) used.add(row.dog_id);
  for (const row of (slotRes.data ?? []) as Array<{ dog_id: string | null }>) if (row.dog_id) used.add(row.dog_id);
  for (const row of (slotLegacyRes.data ?? []) as Array<{ dog_ids: string[] | null }>) {
    for (const id of row.dog_ids ?? []) used.add(id);
  }

  const unused = ids.filter((id) => !used.has(id));
  if (unused.length === 0) return;

  const { error } = await supabaseAdmin
    .from('dogs')
    .delete()
    .in('id', unused)
    .eq('owner_id', userId)
    .eq('is_guest', true);

  if (error) console.error('Guest dogs cleanup failed', error);
}
