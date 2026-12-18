import { NextResponse } from 'next/server';
import { requireStaffAccess } from '@/lib/admin/auth';
import { getAdminUserDetail, updateAdminUserProfile } from '@/lib/admin/data';
import { setAdminUserDeleted } from '@/lib/admin/management';
import { adminErrorResponse } from '@/lib/admin/route';
import { assertUuid, sanitizeAdminAccountPatch, sanitizeProfilePatch } from '@/lib/admin/validation';

export async function GET(
  _request: Request,
  context: { params: Promise<{ userId: string }> }
) {
  try {
    const access = await requireStaffAccess('view');

    const { userId } = await context.params;
    const normalizedUserId = assertUuid(userId, 'Utente');
    const detail = await getAdminUserDetail(normalizedUserId, access.canManage ? 'full' : 'limited');

    if (!detail) {
      return NextResponse.json({ error: 'Utente non trovato.' }, { status: 404 });
    }

    return NextResponse.json(detail);
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ userId: string }> }
) {
  try {
    await requireStaffAccess(request, 'manage');

    const { userId } = await context.params;
    const normalizedUserId = assertUuid(userId, 'Utente');
    const body = await request.json().catch(() => null);
    const profile = await updateAdminUserProfile(normalizedUserId, {
      ...sanitizeProfilePatch(body),
      ...sanitizeAdminAccountPatch(body),
    });
    return NextResponse.json(profile);
  } catch (error) {
    return adminErrorResponse(error);
  }
}

// Soft-delete: nasconde l'utente dalle liste e ne blocca l'accesso.
export async function DELETE(
  request: Request,
  context: { params: Promise<{ userId: string }> }
) {
  try {
    await requireStaffAccess(request, 'manage');

    const { userId } = await context.params;
    const normalizedUserId = assertUuid(userId, 'Utente');
    await setAdminUserDeleted(normalizedUserId, true);

    return NextResponse.json({ ok: true });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
