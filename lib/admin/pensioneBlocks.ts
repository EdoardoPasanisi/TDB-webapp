// Blocco periodi pensione: CRUD per il gestionale + verifica conflitto per utente.
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { normalizeDogBreedLookupKey } from '@/data/dogBreeds';
import {
  formatBlockPeriod,
  type AccommodationBlockPeriod,
} from '@/lib/services/pensione/accommodationBlocks';

export type PensioneBlockScope = 'ALL' | 'BREEDS' | 'ACCOMMODATIONS';

export type PensioneBlockRecord = {
  id: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  scope: PensioneBlockScope;
  breeds: string[];
  accommodations: string[];
  notes: string | null;
  createdAt: string;
};

type PensioneBlockRow = {
  id: string;
  start_date: string;
  end_date: string;
  scope: PensioneBlockScope;
  breeds: string[] | null;
  accommodations?: string[] | null;
  notes: string | null;
  created_at: string;
};

const BLOCK_COLUMNS = 'id, start_date, end_date, scope, breeds, accommodations, notes, created_at';
const LEGACY_BLOCK_COLUMNS = 'id, start_date, end_date, scope, breeds, notes, created_at';

/** Blocchi attivi che si sovrappongono a [startDate, endDate]. */
async function fetchActiveBlockRows(startDate: string, endDate: string) {
  const run = (columns: string) =>
    supabaseAdmin
      .from('pensione_blocks')
      .select(columns)
      .eq('is_active', true)
      .lte('start_date', endDate)
      .gte('end_date', startDate)
      .order('start_date', { ascending: true });

  const result = await run(BLOCK_COLUMNS);
  // Migration 20261213 non ancora applicata: niente colonna accommodations.
  if (result.error && (result.error.code === '42703' || /accommodations/.test(result.error.message ?? ''))) {
    return run(LEGACY_BLOCK_COLUMNS);
  }
  return result;
}

function mapRow(row: PensioneBlockRow): PensioneBlockRecord {
  return {
    id: row.id,
    startDate: row.start_date,
    endDate: row.end_date,
    scope: row.scope,
    breeds: row.breeds ?? [],
    accommodations: row.accommodations ?? [],
    notes: row.notes ?? null,
    createdAt: row.created_at,
  };
}

export async function listPensioneBlocks(args: {
  startDate: string;
  endDate: string;
}): Promise<PensioneBlockRecord[]> {
  const { startDate, endDate } = args;

  // Tutti i blocchi attivi che si sovrappongono alla finestra richiesta.
  const { data, error } = await fetchActiveBlockRows(startDate, endDate);

  if (error) {
    throw new Error(error.message ?? 'Impossibile caricare i blocchi pensione.');
  }

  return ((data ?? []) as unknown as PensioneBlockRow[]).map(mapRow);
}

export async function upsertPensioneBlock(input: {
  blockId?: string | null;
  startDate: string;
  endDate: string;
  scope: PensioneBlockScope;
  breeds: string[];
  accommodations: string[];
  notes?: string | null;
  createdBy?: string | null;
}): Promise<PensioneBlockRecord> {
  const {
    blockId = null,
    startDate,
    endDate,
    scope,
    breeds,
    accommodations,
    notes = null,
    createdBy = null,
  } = input;

  const payload = {
    start_date: startDate,
    end_date: endDate,
    scope,
    breeds: scope === 'BREEDS' ? breeds : [],
    accommodations: scope === 'ACCOMMODATIONS' ? accommodations : [],
    notes,
    is_active: true,
  };

  const operation = blockId
    ? supabaseAdmin.from('pensione_blocks').update(payload).eq('id', blockId)
    : supabaseAdmin.from('pensione_blocks').insert({ ...payload, created_by: createdBy });

  const { data, error } = await operation
    .select(BLOCK_COLUMNS)
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Impossibile salvare il blocco pensione.');
  }

  return mapRow(data as PensioneBlockRow);
}

export async function deletePensioneBlock(blockId: string): Promise<void> {
  const { error } = await supabaseAdmin.from('pensione_blocks').delete().eq('id', blockId);
  if (error) {
    throw new Error(error.message ?? 'Impossibile eliminare il blocco pensione.');
  }
}

export type PensioneBlockConflict = {
  /** Bloccato a prescindere dall'alloggio (tutti, razza, cliente bloccato). */
  blocked: boolean;
  periods: Array<{ startDate: string; endDate: string }>;
  /** Alloggi chiusi nel periodo: bloccano solo chi sceglie quell'alloggio. */
  accommodationBlocks: AccommodationBlockPeriod[];
};

/**
 * Verifica se il periodo [startDate, endDate] è bloccato per l'utente:
 * - scope ALL → bloccato sempre;
 * - scope BREEDS → bloccato se l'utente possiede almeno un cane attivo la cui razza
 *   (breed o una delle origin_breeds) compare tra le razze bloccate.
 * Se anche un solo cane è bloccato, l'utente è bloccato per l'intero periodo.
 * I blocchi per alloggio non bloccano l'utente: vengono restituiti in
 * `accommodationBlocks` e valgono solo per chi sceglie quell'alloggio.
 */
export async function findPensioneBlockConflict(args: {
  userId: string;
  startDate: string;
  endDate: string;
}): Promise<PensioneBlockConflict> {
  const { userId, startDate, endDate } = args;

  // Cliente bloccato dallo staff: per lui la pensione risulta piena in qualsiasi periodo.
  if (await isPensioneUserBlocked(userId)) {
    return { blocked: true, periods: [{ startDate, endDate }], accommodationBlocks: [] };
  }

  const { data: blockRows, error: blocksError } = await fetchActiveBlockRows(startDate, endDate);

  if (blocksError) {
    throw new Error(blocksError.message ?? 'Impossibile verificare i blocchi pensione.');
  }

  const blocks = ((blockRows ?? []) as unknown as PensioneBlockRow[]).map(mapRow);
  if (blocks.length === 0) {
    return { blocked: false, periods: [], accommodationBlocks: [] };
  }

  const periods: Array<{ startDate: string; endDate: string }> = [];
  const accommodationBlocks: AccommodationBlockPeriod[] = [];

  // Per i blocchi "per razze" servono le razze dei cani dell'utente.
  const breedBlocks = blocks.filter((block) => block.scope === 'BREEDS');

  let ownerBreedKeys: Set<string> | null = null;
  if (breedBlocks.length > 0) {
    const { data: dogRows, error: dogsError } = await supabaseAdmin
      .from('dogs')
      .select('breed, origin_breeds')
      .eq('owner_id', userId)
      .eq('is_active', true);

    if (dogsError) {
      throw new Error(dogsError.message ?? 'Impossibile verificare le razze dei cani.');
    }

    ownerBreedKeys = new Set<string>();
    for (const dog of (dogRows ?? []) as Array<{ breed: string | null; origin_breeds: string[] | null }>) {
      const key = normalizeDogBreedLookupKey(dog.breed);
      if (key) ownerBreedKeys.add(key);
      for (const origin of dog.origin_breeds ?? []) {
        const originKey = normalizeDogBreedLookupKey(origin);
        if (originKey) ownerBreedKeys.add(originKey);
      }
    }
  }

  for (const block of blocks) {
    if (block.scope === 'ALL') {
      periods.push({ startDate: block.startDate, endDate: block.endDate });
      continue;
    }
    if (block.scope === 'ACCOMMODATIONS') {
      for (const key of block.accommodations) {
        accommodationBlocks.push({ key, startDate: block.startDate, endDate: block.endDate });
      }
      continue;
    }
    if (!ownerBreedKeys || ownerBreedKeys.size === 0) continue;
    const blockKeys = block.breeds.map((breed) => normalizeDogBreedLookupKey(breed));
    const matches = blockKeys.some((key) => key && ownerBreedKeys!.has(key));
    if (matches) {
      periods.push({ startDate: block.startDate, endDate: block.endDate });
    }
  }

  return { blocked: periods.length > 0, periods, accommodationBlocks };
}

// --- Clienti bloccati -------------------------------------------------------

function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === 'PGRST205' || /pensione_blocked_users/.test(error.message ?? '');
}

export type PensioneUserBlock = {
  blocked: boolean;
  notes: string | null;
  createdAt: string | null;
};

export async function getPensioneUserBlock(userId: string): Promise<PensioneUserBlock> {
  const { data, error } = await supabaseAdmin
    .from('pensione_blocked_users')
    .select('notes, created_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    // Migration non ancora applicata: nessun cliente bloccato.
    if (isMissingTableError(error)) return { blocked: false, notes: null, createdAt: null };
    throw new Error(error.message ?? 'Impossibile verificare il blocco del cliente.');
  }

  const row = data as { notes: string | null; created_at: string } | null;
  return { blocked: Boolean(row), notes: row?.notes ?? null, createdAt: row?.created_at ?? null };
}

export async function isPensioneUserBlocked(userId: string): Promise<boolean> {
  return (await getPensioneUserBlock(userId)).blocked;
}

export async function setPensioneUserBlocked(input: {
  userId: string;
  blocked: boolean;
  notes?: string | null;
  createdBy?: string | null;
}): Promise<PensioneUserBlock> {
  const { userId, blocked, notes = null, createdBy = null } = input;

  if (!blocked) {
    const { error } = await supabaseAdmin.from('pensione_blocked_users').delete().eq('user_id', userId);
    if (error) throw new Error(error.message ?? 'Impossibile sbloccare il cliente.');
    return { blocked: false, notes: null, createdAt: null };
  }

  const { data, error } = await supabaseAdmin
    .from('pensione_blocked_users')
    .upsert({ user_id: userId, notes, created_by: createdBy }, { onConflict: 'user_id' })
    .select('notes, created_at')
    .single();

  if (error || !data) {
    if (isMissingTableError(error)) {
      throw new Error('Funzione non ancora attiva: applica la migration pensione_blocked_users.');
    }
    throw new Error(error?.message ?? 'Impossibile bloccare il cliente.');
  }

  const row = data as { notes: string | null; created_at: string };
  return { blocked: true, notes: row.notes ?? null, createdAt: row.created_at };
}

/** Messaggio chiaro per l'utente con i periodi non disponibili. */
export function formatBlockedPeriodsMessage(
  periods: Array<{ startDate: string; endDate: string }>
): string {
  if (periods.length === 0) {
    return 'Non c’è posto in pensione per il periodo selezionato.';
  }
  const parts = periods.map(formatBlockPeriod);
  return `Non c’è posto in pensione per ${parts.join(' e ')}. Scegli un altro periodo.`;
}
