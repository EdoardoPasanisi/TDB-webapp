import { NextResponse } from 'next/server';
import { createManageStaffNotifications } from '@/lib/admin/notifications';
import { formatPersonName } from '@/lib/admin/utils';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { humanizeErrorMessage } from '@/lib/errors/humanize';
import { RouteAuthError, requireRequestUser, routeAuthErrorResponse } from '@/lib/server/routeAuth';
import {
  buildMissingRequiredCustomerBookingMessage,
  getMissingRequiredCustomerBookingFields,
  getMissingRequiredPetBookingFields,
  type CustomerBookingRequirementProfile,
} from '@/lib/bookings/customerBookingRequirements';
import { DEFAULT_TAXI } from '@/lib/services/pensione/constants';
import { loadAccommodationCatalog } from '@/lib/services/pensione/accommodationsServer';
import { isPlainObject, normalizeUuid, parsePensioneBookingInput } from '@/lib/services/pensione/parseInput';
import {
  buildBookingPayload,
  buildBookingDogsPayload,
  findAccommodationSelectionError,
} from '@/lib/services/pensione/persist';
import { findPensioneBlockConflict, formatBlockedPeriodsMessage } from '@/lib/admin/pensioneBlocks';
import type { DogLite } from '@/lib/services/pensione/types';
import {
  computeDaysCount,
  computePricing,
  validateTimeWindow,
} from '@/lib/services/pensione/utils';
import { findHolidayTransitError } from '@/lib/services/pensione/holidays';
import {
  formatBlockedAccommodationsMessage,
  selectedAccommodationBlocks,
} from '@/lib/services/pensione/accommodationBlocks';
import { loadClosedDayOverrides } from '@/lib/services/pensione/closedDaysServer';
import {
  GuestDogsError,
  deleteUnusedGuestDogs,
  parseGuestDogs,
  upsertGuestDogs,
} from '@/lib/bookings/guestDogs';
import type {
  AccommodationKey,
  BookingDogExtras,
  BookingStatus,
  TaxiDistanceBand,
  TaxiOption,
} from '@/types/booking';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EDITABLE_STATUSES = new Set<BookingStatus>(['PENDING', 'CONFIRMED']);

type OwnedDogRow = {
  id: string;
  owner_id: string;
  name: string;
  species: import('@/types/dog').PetSpecies | null;
  microchip: string | null;
  birth_date: string | null;
  libretto_name: string | null;
  size_category: DogLite['size_category'];
  grooming_difficulty: DogLite['grooming_difficulty'];
  is_guest: boolean | null;
};

type StoredBookingRow = {
  id: string;
  user_id: string;
  service_type: string;
  status: BookingStatus | null;
  dog_id: string | null;
  start_date: string;
  end_date: string | null;
  arrival_time: string | null;
  departure_time: string | null;
  notes: string | null;
  dogs_count: number | null;
  taxi_option: TaxiOption | null;
  taxi_distance_band: TaxiDistanceBand | null;
  taxi_price: number | null;
  taxi_pickup_time: string | null;
  taxi_return_time: string | null;
  alloggio_total_full: number | null;
  alloggio_discount_percent: number | null;
  alloggio_total_discounted: number | null;
  extras_total: number | null;
  total_price: number | null;
};

type StoredBookingDogRow = {
  booking_id: string;
  dog_id: string;
  accommodation_type: AccommodationKey;
  accommodation_price_per_day: number;
  days_count: number;
  accommodation_subtotal: number;
  extras: BookingDogExtras | null;
  extras_subtotal: number;
  per_dog_total: number;
};

export async function POST(request: Request) {
  // Cani ospite creati da questa richiesta (aziende): eliminati se il salvataggio fallisce.
  const guestCleanup = { userId: '', ids: [] as string[] };

  try {
    const { userId } = await requireRequestUser(request);

    const rawBody = await request.json().catch(() => null);
    const input = parsePensioneBookingInput(rawBody);

    if (!input) {
      return NextResponse.json({ error: 'Payload prenotazione non valido.' }, { status: 400 });
    }

    if (input.endDate < input.startDate) {
      return NextResponse.json(
        { error: 'La data di partenza deve essere uguale o successiva alla data di arrivo.' },
        { status: 400 }
      );
    }

    const arrivalError = validateTimeWindow('L’orario di arrivo', input.arrivalTime, input.startDate);
    if (arrivalError) {
      return NextResponse.json({ error: arrivalError }, { status: 400 });
    }

    const departureError = validateTimeWindow('L’orario di partenza', input.departureTime, input.endDate);
    if (departureError) {
      return NextResponse.json({ error: departureError }, { status: 400 });
    }

    // Nei festivi e nei giorni di chiusura niente ingressi né uscite (si può restare a cavallo).
    const holidayError = findHolidayTransitError(
      input.startDate,
      input.endDate,
      await loadClosedDayOverrides()
    );
    if (holidayError) {
      return NextResponse.json({ error: holidayError }, { status: 400 });
    }

    const daysCount = computeDaysCount(input.startDate, input.endDate, input.departureTime);
    if (daysCount <= 0) {
      return NextResponse.json({ error: 'Date prenotazione non valide.' }, { status: 400 });
    }

    // Blocco periodi pensione: se il periodo selezionato è chiuso per questo utente
    // (per tutti oppure per la razza di uno dei suoi cani), rifiutiamo indicando il periodo.
    const blockConflict = await findPensioneBlockConflict({
      userId,
      startDate: input.startDate,
      endDate: input.endDate,
    });
    if (blockConflict.blocked) {
      return NextResponse.json(
        { error: formatBlockedPeriodsMessage(blockConflict.periods) },
        { status: 400 }
      );
    }

    const [
      { data: profile, error: profileError },
      { data: identityDocuments, error: identityDocumentsError },
    ] = await Promise.all([
      supabaseAdmin
        .from('profiles')
        .select('account_type, first_name, last_name, phone, fiscal_code, address_line, city, zip_code, province, id_document_path')
        .eq('user_id', userId)
        .maybeSingle(),
      supabaseAdmin
        .from('user_documents')
        .select('side, path')
        .eq('user_id', userId)
        .eq('kind', 'ID_DOCUMENT')
        .in('status', ['PENDING', 'ACCEPTED'])
        .order('created_at', { ascending: false }),
    ]);

    if (profileError || identityDocumentsError) {
      return NextResponse.json(
        { error: 'Impossibile verificare i dati del profilo.' },
        { status: 500 }
      );
    }

    // Servono entrambi i lati (fronte + retro). Le righe legacy (side NULL)
    // sono trattate come fronte (vedi migration di backfill).
    const idDocRows = (identityDocuments ?? []) as Array<{ side?: string | null; path?: string | null }>;
    const hasIdFront = idDocRows.some(
      (row) => (row.side ?? 'FRONT') === 'FRONT' && String(row.path ?? '').trim().length > 0
    );
    const hasIdBack = idDocRows.some(
      (row) => row.side === 'BACK' && String(row.path ?? '').trim().length > 0
    );
    const hasUploadedIdentityDocument = hasIdFront && hasIdBack;

    const missingRequiredFields = getMissingRequiredCustomerBookingFields(
      {
        ...((profile ?? {}) as CustomerBookingRequirementProfile),
        has_id_document: hasUploadedIdentityDocument,
      }
    );

    if (missingRequiredFields.length > 0) {
      return NextResponse.json(
        { error: buildMissingRequiredCustomerBookingMessage(missingRequiredFields) },
        { status: 400 }
      );
    }

    // Aziende: prenotano senza registrare i cani. Ogni cane della prenotazione arriva in
    // `guestDogs` (id generato dal client + nome/specie/taglia facoltativi) e diventa un
    // cane "ospite" dell'azienda prima del calcolo prezzi.
    const isCompany =
      (profile as { account_type?: string | null } | null)?.account_type === 'COMPANY';
    const guestDogsRaw = isPlainObject(rawBody) ? rawBody.guestDogs : undefined;

    if (guestDogsRaw !== undefined && !isCompany) {
      return NextResponse.json(
        { error: 'Solo i profili aziendali possono prenotare senza registrare i cani.' },
        { status: 400 }
      );
    }

    if (isCompany) {
      const guestDogs = parseGuestDogs(guestDogsRaw);
      if (!guestDogs) {
        return NextResponse.json({ error: 'Indica almeno un cane per la prenotazione.' }, { status: 400 });
      }
      const guestIds = new Set(guestDogs.map((guest) => guest.id));
      if (
        guestIds.size !== input.selectedDogIds.length ||
        !input.selectedDogIds.every((dogId) => guestIds.has(dogId))
      ) {
        return NextResponse.json({ error: 'Payload prenotazione non valido.' }, { status: 400 });
      }
      guestCleanup.userId = userId;
      guestCleanup.ids = await upsertGuestDogs(userId, guestDogs);
    }

    // Da qui in poi ogni errore elimina i cani ospite appena creati.
    const failJson = async (body: { error: string }, init?: ResponseInit) => {
      if (guestCleanup.ids.length > 0) {
        await deleteUnusedGuestDogs(guestCleanup.userId, guestCleanup.ids).catch(() => undefined);
        guestCleanup.ids = [];
      }
      return NextResponse.json(body, init);
    };

    const { data: ownedDogs, error: dogsError } = await supabaseAdmin
      .from('dogs')
      .select('id, owner_id, name, species, microchip, birth_date, libretto_name, size_category, grooming_difficulty, is_guest')
      .in('id', input.selectedDogIds)
      .eq('owner_id', userId)
      .eq('is_active', true);

    if (dogsError) {
      return await failJson({ error: 'Errore caricando i pet selezionati.' }, { status: 400 });
    }

    const ownedDogRows = (ownedDogs ?? []) as OwnedDogRow[];
    if (ownedDogRows.length !== input.selectedDogIds.length) {
      return await failJson({ error: 'Uno o più pet selezionati non sono validi.' }, { status: 400 });
    }

    // Requisiti pet obbligatori (anno di nascita; microchip + libretto per i cani).
    for (const dog of ownedDogRows) {
      // I cani ospite delle aziende non hanno requisiti (microchip, libretto, ...).
      if (dog.is_guest) continue;
      const petMissing = getMissingRequiredPetBookingFields({
        name: dog.name,
        species: dog.species,
        birth_date: dog.birth_date,
        microchip: dog.microchip,
        libretto_name: dog.libretto_name,
      });
      if (petMissing.length > 0) {
        return await failJson(
          { error: `Completa i dati di ${dog.name} per prenotare: ${petMissing.join(', ')}.` },
          { status: 400 }
        );
      }
    }

    // Alloggio attivo e coerente con la specie (cane: no gattile; gatto: solo gattile;
    // altro: non prenotabile).
    const catalog = await loadAccommodationCatalog();
    const accommodationError = findAccommodationSelectionError(catalog, ownedDogRows, input);
    if (accommodationError) {
      return await failJson({ error: accommodationError }, { status: 400 });
    }

    // Alloggi chiusi dallo staff nel periodo (blocco "per alloggio").
    const blockedAccommodationMessage = formatBlockedAccommodationsMessage(
      selectedAccommodationBlocks(
        blockConflict.accommodationBlocks,
        input.selectedDogIds.map((dogId) => input.perDogForm[dogId]?.accommodationType ?? '')
      ),
      catalog
    );
    if (blockedAccommodationMessage) {
      return await failJson({ error: blockedAccommodationMessage }, { status: 400 });
    }

    const dogMap = new Map<string, DogLite>(
      ownedDogRows.map((dog) => [
        dog.id,
        {
          id: dog.id,
          name: dog.name,
          photo_path: null,
          updated_at: null,
          size_category: dog.size_category ?? null,
          grooming_difficulty: dog.grooming_difficulty ?? null,
        },
      ])
    );

    const pricing = computePricing({
      catalog,
      selectedDogIds: input.selectedDogIds,
      daysCount,
      dogs: Array.from(dogMap.values()),
      perDogForm: input.perDogForm,
      taxiOption: input.taxiOption,
      taxiDistanceBand: input.taxiDistanceBand ?? DEFAULT_TAXI.distanceBand,
    });

    if (pricing.totalPrice <= 0) {
      return await failJson({ error: 'Impossibile calcolare il prezzo.' }, { status: 400 });
    }

    const bookingPayload = buildBookingPayload({
      firstDogId: input.selectedDogIds[0],
      input,
      pricing,
    });
    const ownerName = formatPersonName(
      (profile as { first_name?: string | null } | null)?.first_name ?? null,
      (profile as { last_name?: string | null } | null)?.last_name ?? null
    );
    const dogsLabel =
      ownedDogRows.length === 1
        ? ownedDogRows[0]?.name ?? '1 cane'
        : `${ownedDogRows.length} cani`;

    if (input.bookingId) {
      const { data: previousBooking, error: previousBookingError } = await supabaseAdmin
        .from('bookings')
        .select(
          'id, user_id, service_type, status, dog_id, start_date, end_date, arrival_time, departure_time, notes, dogs_count, taxi_option, taxi_distance_band, taxi_price, taxi_pickup_time, taxi_return_time, alloggio_total_full, alloggio_discount_percent, alloggio_total_discounted, extras_total, total_price'
        )
        .eq('id', input.bookingId)
        .eq('user_id', userId)
        .maybeSingle();

      const previousBookingRow = (previousBooking ?? null) as StoredBookingRow | null;

      if (previousBookingError || !previousBookingRow || previousBookingRow.service_type !== 'PENSIONE') {
        return await failJson({ error: 'Prenotazione non trovata.' }, { status: 404 });
      }

      if (!EDITABLE_STATUSES.has(previousBookingRow.status ?? 'PENDING')) {
        return await failJson({ error: 'La prenotazione non è modificabile nello stato attuale.' }, { status: 400 });
      }

      const { data: previousBookingDogs, error: previousBookingDogsError } = await supabaseAdmin
        .from('booking_dogs')
        .select(
          'booking_id, dog_id, accommodation_type, accommodation_price_per_day, days_count, accommodation_subtotal, extras, extras_subtotal, per_dog_total'
        )
        .eq('booking_id', input.bookingId);

      if (previousBookingDogsError) {
        return await failJson({ error: 'Errore caricando il dettaglio prenotazione.' }, { status: 400 });
      }

      const previousBookingDogRows = (previousBookingDogs ?? []) as StoredBookingDogRow[];

      const { error: bookingUpdateError } = await supabaseAdmin
        .from('bookings')
        .update(bookingPayload)
        .eq('id', input.bookingId)
        .eq('user_id', userId);

      if (bookingUpdateError) {
        return await failJson({ error: 'Errore nel salvataggio della prenotazione.' }, { status: 400 });
      }

      const { error: deleteDogsError } = await supabaseAdmin
        .from('booking_dogs')
        .delete()
        .eq('booking_id', input.bookingId);

      if (deleteDogsError) {
        await supabaseAdmin.from('bookings').update(previousBookingRow).eq('id', input.bookingId).eq('user_id', userId);
        return await failJson({ error: 'Errore aggiornando il dettaglio per cane.' }, { status: 500 });
      }

      const nextBookingDogs = buildBookingDogsPayload({
        catalog,
        bookingId: input.bookingId,
        selectedDogIds: input.selectedDogIds,
        dogs: dogMap,
        perDogForm: input.perDogForm,
        daysCount,
      });

      const { error: insertDogsError } = await supabaseAdmin
        .from('booking_dogs')
        .insert(nextBookingDogs);

      if (insertDogsError) {
        await supabaseAdmin.from('bookings').update(previousBookingRow).eq('id', input.bookingId).eq('user_id', userId);
        if (previousBookingDogRows.length > 0) {
          await supabaseAdmin.from('booking_dogs').insert(previousBookingDogRows);
        }
        return await failJson(
          { error: 'La prenotazione non è stata aggiornata correttamente. Riprova.' },
          { status: 500 }
        );
      }

      guestCleanup.ids = []; // salvata: i cani ospite restano.

      if (isCompany) {
        // Cani ospite tolti dalla prenotazione: non servono più.
        await deleteUnusedGuestDogs(
          userId,
          previousBookingDogRows
            .map((row) => row.dog_id)
            .filter((dogId) => !input.selectedDogIds.includes(dogId))
        );
      }

      try {
        await createManageStaffNotifications({
          type: 'BOOKING_ACTION_REQUIRED',
          title: 'Prenotazione pensione aggiornata',
          body: `${ownerName} ha modificato una pensione per ${dogsLabel}.`,
          data: {
            href: '/admin?tab=services',
            adminTab: 'services',
            bookingId: input.bookingId,
          },
        });
      } catch (notificationError) {
        console.error('Admin booking notification failed:', notificationError);
      }

      return NextResponse.json({ bookingId: input.bookingId });
    }

    const { data: bookingInsert, error: bookingInsertError } = await supabaseAdmin
      .from('bookings')
      .insert({
        user_id: userId,
        status: 'PENDING',
        ...bookingPayload,
      })
      .select('id')
      .single();

    if (bookingInsertError || !bookingInsert?.id) {
      return await failJson({ error: 'Errore nel salvataggio della prenotazione.' }, { status: 400 });
    }

    const bookingId = String(bookingInsert.id);
    const bookingDogsPayload = buildBookingDogsPayload({
      catalog,
      bookingId,
      selectedDogIds: input.selectedDogIds,
      dogs: dogMap,
      perDogForm: input.perDogForm,
      daysCount,
    });

    const { error: bookingDogsError } = await supabaseAdmin
      .from('booking_dogs')
      .insert(bookingDogsPayload);

    if (bookingDogsError) {
      await supabaseAdmin.from('bookings').delete().eq('id', bookingId).eq('user_id', userId);
      return await failJson(
        { error: 'La prenotazione principale è stata salvata, ma il dettaglio per cane non è andato a buon fine.' },
        { status: 500 }
      );
    }

    guestCleanup.ids = []; // salvata: i cani ospite restano.

    try {
      await createManageStaffNotifications({
        type: 'BOOKING_ACTION_REQUIRED',
        title: 'Nuova richiesta pensione',
        body: `${ownerName} ha inviato una richiesta pensione per ${dogsLabel}.`,
        data: {
          href: '/admin?tab=services',
          adminTab: 'services',
          bookingId,
        },
      });
    } catch (notificationError) {
      console.error('Admin booking notification failed:', notificationError);
    }

    return NextResponse.json({ bookingId });
  } catch (error) {
    if (guestCleanup.ids.length > 0) {
      await deleteUnusedGuestDogs(guestCleanup.userId, guestCleanup.ids).catch(() => undefined);
    }

    if (error instanceof GuestDogsError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    if (error instanceof RouteAuthError) {
      return routeAuthErrorResponse(error, {
        error: humanizeErrorMessage(error.message, 'Devi accedere per continuare con la prenotazione.'),
      });
    }

    return NextResponse.json(
      { error: humanizeErrorMessage(error, 'Non siamo riusciti a salvare la prenotazione. Riprova.') },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const { userId } = await requireRequestUser(request);
    const rawBody = await request.json().catch(() => null);
    const bookingId = isPlainObject(rawBody) ? normalizeUuid(rawBody.bookingId) : null;

    if (!bookingId) {
      return NextResponse.json(
        { error: 'Manca il riferimento della prenotazione oppure non è valido.' },
        { status: 400 }
      );
    }

    const { data: booking, error: bookingError } = await supabaseAdmin
      .from('bookings')
      .select('id, user_id, service_type, status')
      .eq('id', bookingId)
      .eq('user_id', userId)
      .maybeSingle();

    const bookingRow = (booking ?? null) as Pick<StoredBookingRow, 'id' | 'user_id' | 'service_type' | 'status'> | null;

    if (bookingError || !bookingRow || bookingRow.service_type !== 'PENSIONE') {
      return NextResponse.json({ error: 'Prenotazione non trovata.' }, { status: 404 });
    }

    if (bookingRow.status === 'CANCELLED') {
      return NextResponse.json({ bookingId, cancelled: true, alreadyCancelled: true });
    }

    if (!EDITABLE_STATUSES.has(bookingRow.status ?? 'PENDING')) {
      return NextResponse.json(
        { error: 'La prenotazione non può essere annullata nello stato attuale.' },
        { status: 400 }
      );
    }

    const { error: cancelError } = await supabaseAdmin
      .from('bookings')
      .update({ status: 'CANCELLED' })
      .eq('id', bookingId)
      .eq('user_id', userId);

    if (cancelError) {
      return NextResponse.json({ error: 'Errore durante l’annullamento della prenotazione.' }, { status: 500 });
    }

    return NextResponse.json({ bookingId, cancelled: true });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return routeAuthErrorResponse(error, {
        error: humanizeErrorMessage(error.message, 'Devi accedere per modificare la prenotazione.'),
      });
    }

    return NextResponse.json(
      { error: humanizeErrorMessage(error, 'Non siamo riusciti ad annullare la prenotazione. Riprova.') },
      { status: 500 }
    );
  }
}
