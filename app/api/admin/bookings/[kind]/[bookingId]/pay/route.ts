import { NextResponse } from 'next/server';
import { requireStaffAccess } from '@/lib/admin/auth';
import { adminErrorResponse } from '@/lib/admin/route';
import { assertUuid } from '@/lib/admin/validation';
import { settleAdminBooking } from '@/lib/admin/wallet';

// "Segna pagata" sulla singola pensione: registra l'incasso solo per questa prenotazione.
export async function POST(
  request: Request,
  context: { params: Promise<{ kind: string; bookingId: string }> }
) {
  try {
    const access = await requireStaffAccess(request, 'manage');
    const { kind, bookingId } = await context.params;
    if (String(kind ?? '').toLowerCase() !== 'pensione') {
      return NextResponse.json(
        { error: 'Solo le prenotazioni pensione si possono segnare pagate singolarmente.' },
        { status: 400 }
      );
    }

    const body = (await request.json().catch(() => null)) as { amountEur?: unknown } | null;
    const amountEur = Number(body?.amountEur);
    if (!Number.isFinite(amountEur) || amountEur < 0) {
      return NextResponse.json({ error: 'Importo non valido.' }, { status: 400 });
    }

    return NextResponse.json(
      await settleAdminBooking({
        bookingId: assertUuid(bookingId, 'Prenotazione'),
        amountEur,
        staffUserId: access.userId,
      })
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}
