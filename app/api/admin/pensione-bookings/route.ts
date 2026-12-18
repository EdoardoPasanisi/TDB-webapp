import { NextResponse } from 'next/server';
import { requireStaffAccess } from '@/lib/admin/auth';
import { adminErrorResponse } from '@/lib/admin/route';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { sanitizeAdminPensioneBookingUserId, assertUuid } from '@/lib/admin/validation';
import { parsePensioneBookingInput } from '@/lib/services/pensione/parseInput';
import { createPensioneBooking, PensioneBookingError } from '@/lib/services/pensione/persist';
import { createManageStaffNotifications } from '@/lib/admin/notifications';
import {
  GuestDogsError,
  deleteUnusedGuestDogs,
  isCompanyUser,
  parseGuestDogs,
  upsertGuestDogs,
} from '@/lib/bookings/guestDogs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Cani prenotabili in pensione per un dato utente (usato dal form gestionale).
export async function GET(request: Request) {
  try {
    await requireStaffAccess('view');

    const { searchParams } = new URL(request.url);
    const userId = assertUuid(searchParams.get('userId'), 'Utente');

    const { data, error } = await supabaseAdmin
      .from('dogs')
      .select('id, name, photo_path, updated_at, size_category, grooming_difficulty, species, microchip, birth_date, libretto_name')
      .eq('owner_id', userId)
      .eq('is_active', true)
      .eq('is_guest', false)
      .order('name', { ascending: true });

    if (error) {
      throw new Error(error.message ?? 'Impossibile caricare i cani dell’utente.');
    }

    // Aziende: il form usa cani "ospite" (non registrati) al posto dei pet.
    const isCompany = await isCompanyUser(userId);

    // In pensione si prenotano solo cani e gatti ("altro" non è prenotabile).
    const dogs = ((data ?? []) as Array<{ species: string | null }>).filter(
      (dog) => (dog.species ?? 'DOG') !== 'OTHER'
    );

    return NextResponse.json({ dogs, isCompany });
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const guestCleanup = { userId: '', ids: [] as string[] };

  try {
    await requireStaffAccess(request, 'manage');

    const rawBody = await request.json().catch(() => null);
    const userId = sanitizeAdminPensioneBookingUserId(rawBody);
    const input = parsePensioneBookingInput(rawBody);

    if (!input) {
      return NextResponse.json({ error: 'Payload prenotazione non valido.' }, { status: 400 });
    }

    // Aziende: cani "ospite" creati al volo (vedi lib/bookings/guestDogs.ts).
    if (isPlainObjectBody(rawBody) && rawBody.guestDogs !== undefined) {
      if (!(await isCompanyUser(userId))) {
        return NextResponse.json(
          { error: 'Solo i profili aziendali possono prenotare senza registrare i cani.' },
          { status: 400 }
        );
      }
      const guestDogs = parseGuestDogs(rawBody.guestDogs);
      const guestIds = new Set((guestDogs ?? []).map((guest) => guest.id));
      if (
        !guestDogs ||
        guestIds.size !== input.selectedDogIds.length ||
        !input.selectedDogIds.every((dogId) => guestIds.has(dogId))
      ) {
        return NextResponse.json({ error: 'Indica almeno un cane per la prenotazione.' }, { status: 400 });
      }
      guestCleanup.userId = userId;
      guestCleanup.ids = await upsertGuestDogs(userId, guestDogs);
    }

    // Lo staff crea la prenotazione già CONFERMATA e bypassa i blocchi pensione.
    const { bookingId, ownerName, dogsLabel } = await createPensioneBooking({
      userId,
      input,
      status: 'CONFIRMED',
      enforcePetRequirements: false,
    });
    guestCleanup.ids = []; // salvata: i cani ospite restano.

    try {
      await createManageStaffNotifications({
        type: 'BOOKING_ACTION_REQUIRED',
        title: 'Prenotazione pensione creata',
        body: `Prenotazione pensione creata dallo staff per ${ownerName} (${dogsLabel}).`,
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
    if (error instanceof PensioneBookingError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return adminErrorResponse(error);
  }
}

function isPlainObjectBody(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
