'use client';

import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { fetchAdminJson, isAbortError } from '@/lib/admin/client';
import { humanizeErrorMessage } from '@/lib/errors/humanize';
import type {
  AdminAgendaItem,
  AdminServiceKey,
  AdminUserDetail,
  AdminUserListItem,
} from '@/lib/admin/types';
import { getAdminRoleLabel, getAdminServiceLabel } from '@/lib/admin/utils';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import type { Dog } from '@/types/dog';
import type { Profile } from '@/types/profile';
import type { BookingStatus } from '@/types/booking';
import type { ServiceStatus } from '@/types/services';
import { ProfileDetails } from '@/components/profile/ProfileDetails';
import { Card, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { SectionHeader } from '@/components/ui/SectionHeader';
import {
  EMPTY_PROFILE_FORM,
  SEARCH_DEBOUNCE_MS,
  buildProfilePayload,
  cx,
  formatDateTime,
  initProfileForm,
  EmptyCard,
  ErrorCard,
  LoadingCard,
  TimelineCard,
  buildRequiredDogMissing,
} from '@/components/admin/shared';
import { BookingDetailModal, DogDetailModal } from '@/components/admin/modals';
import {
  DocumentCard,
  IdentityDocumentCard,
  groupAdminDocuments,
  type AdminDocumentEntry,
} from '@/components/admin/shared';
import { CreateUserModal } from '@/components/admin/CreateUserModal';
import { WalletLedgerPanel } from '@/components/admin/WalletLedgerPanel';
import { DogEditModal } from '@/components/admin/DogEditModal';
import { petSpeciesLabel } from '@/data/petBreeds';
import { AssignPassModal } from '@/components/admin/AssignPassModal';
import { CreatePensioneBookingModal } from '@/components/admin/CreatePensioneBookingModal';
import { useConfirm } from '@/components/admin/ConfirmProvider';
import { Modal } from '@/components/common/Modal';


type UsersMode = 'all' | 'active' | 'present' | 'deleted';

const MODE_TABS: Array<{ key: UsersMode; label: string }> = [
  { key: 'all', label: 'Tutti' },
  { key: 'active', label: 'Prenotazioni attive' },
  // Clienti con almeno un cane in pensione oggi (filtro lato server).
  { key: 'present', label: 'Cani presenti' },
  { key: 'deleted', label: 'Eliminati' },
];

function formatServicePassStatusLabel(status: string): string {
  if (status === 'LOCKED') return 'Da sbloccare';
  if (status === 'ACTIVE') return 'Attivo';
  if (status === 'CONSUMED') return 'Consumato';
  if (status === 'EXPIRED') return 'Scaduto';
  if (status === 'CANCELLED') return 'Annullato';
  return status;
}

export function UsersTab({ canManage }: { canManage: boolean }) {
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const [mode, setMode] = useState<UsersMode>('all');
  const [listState, setListState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [detailState, setDetailState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<AdminUserListItem[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [profileForm, setProfileForm] = useState(EMPTY_PROFILE_FORM);
  const [profileEditing, setProfileEditing] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  // Errore del salvataggio profilo: sopra "Salva" nel form, non in cima alla colonna.
  const [profileSaveError, setProfileSaveError] = useState<string | null>(null);
  const [selectedDogId, setSelectedDogId] = useState<string | null>(null);
  const [editingDog, setEditingDog] = useState<Dog | null>(null);
  const [addingDog, setAddingDog] = useState(false);
  const [selectedBooking, setSelectedBooking] = useState<AdminAgendaItem | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [bookingModalOpen, setBookingModalOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [userActionBusy, setUserActionBusy] = useState(false);
  const [settleOpen, setSettleOpen] = useState(false);
  const [settleAmount, setSettleAmount] = useState('');
  const [settleSubmitting, setSettleSubmitting] = useState(false);
  const [settleError, setSettleError] = useState<string | null>(null);
  const [waiverUploadBusy, setWaiverUploadBusy] = useState(false);
  const waiverFileInputRef = useRef<HTMLInputElement | null>(null);
  // Su mobile la scheda cliente si apre subito sotto l'utente selezionato;
  // su desktop (≥ lg) resta nella colonna di destra.
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window === 'undefined' ? true : window.matchMedia('(min-width: 1024px)').matches
  );
  const confirm = useConfirm();

  const isDeletedMode = mode === 'deleted';
  const walletDue = Number(
    (detail?.profile as { wallet_due_eur?: number | null } | null)?.wallet_due_eur ?? 0
  );
  const isCompanyDetail = detail?.profile?.account_type === 'COMPANY';
  // I cani "ospite" delle aziende (creati dalle prenotazioni) non sono pet registrati:
  // compaiono solo nelle prenotazioni.
  const registeredDogs = (detail?.dogs ?? []).filter((dog) => !dog.is_guest);

  const buildListUrl = () =>
    isDeletedMode
      ? '/api/admin/users?status=deleted'
      : `/api/admin/users?q=${encodeURIComponent(debouncedQuery)}${mode === 'present' ? '&present=1' : ''}`;

  const applyMode = (list: AdminUserListItem[]) =>
    mode === 'active' ? list.filter((item) => item.activeBookings > 0) : list;

  const loadUsers = async () => {
    setListState('loading');
    setError(null);
    try {
      const data = await fetchAdminJson<{ items: AdminUserListItem[] }>(buildListUrl());
      const next = applyMode(data.items);
      setItems(next);
      setSelectedUserId((current) =>
        current && next.some((item) => item.userId === current) ? current : next[0]?.userId ?? null
      );
      setListState('ready');
    } catch (err) {
      setError(humanizeErrorMessage(err, 'Non siamo riusciti a caricare l’elenco dei clienti.'));
      setListState('error');
    }
  };

  const loadDetail = async (userId: string) => {
    setDetailState('loading');
    setError(null);
    try {
      const data = await fetchAdminJson<AdminUserDetail>(`/api/admin/users/${userId}`);
      setDetail(data);
      setProfileForm(initProfileForm(data.profile));
      setProfileEditing(false);
      setDetailState('ready');
    } catch (err) {
      setError(humanizeErrorMessage(err, 'Non siamo riusciti a caricare il dettaglio del cliente.'));
      setDetailState('error');
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setListState('loading');
    setError(null);

    fetchAdminJson<{ items: AdminUserListItem[] }>(buildListUrl(), { signal: controller.signal })
      .then((data) => {
        const next = mode === 'active' ? data.items.filter((item) => item.activeBookings > 0) : data.items;
        setItems(next);
        setSelectedUserId((current) =>
          current && next.some((item) => item.userId === current) ? current : next[0]?.userId ?? null
        );
        setListState('ready');
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        setError(humanizeErrorMessage(err, 'Non siamo riusciti a caricare l’elenco dei clienti.'));
        setListState('error');
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery, mode]);

  useEffect(() => {
    if (!selectedUserId) {
      setDetail(null);
      setDetailState('idle');
      return;
    }

    const controller = new AbortController();
    setDetailState('loading');
    setError(null);

    fetchAdminJson<AdminUserDetail>(`/api/admin/users/${selectedUserId}`, { signal: controller.signal })
      .then((data) => {
        setDetail(data);
        setProfileForm(initProfileForm(data.profile));
        setProfileEditing(false);
        setDetailState('ready');
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        setError(humanizeErrorMessage(err, 'Non siamo riusciti a caricare il dettaglio del cliente.'));
        setDetailState('error');
      });

    return () => controller.abort();
  }, [selectedUserId]);

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedUserId) return;
    setSavingProfile(true);
    setProfileSaveError(null);
    try {
      const nextProfile = await fetchAdminJson<Profile>(`/api/admin/users/${selectedUserId}`, {
        method: 'PATCH',
        body: JSON.stringify(buildProfilePayload(profileForm, detail?.profile ?? null)),
      });
      setDetail((current) => (current ? { ...current, profile: nextProfile } : current));
      setProfileForm(initProfileForm(nextProfile));
      setProfileEditing(false);
      await loadUsers();
    } catch (err) {
      setProfileSaveError(humanizeErrorMessage(err, 'Non siamo riusciti a salvare il profilo del cliente.'));
    } finally {
      setSavingProfile(false);
    }
  };

  const handleDocumentDecision = async (documentId: string, status: 'ACCEPTED' | 'REJECTED') => {
    await fetchAdminJson(`/api/admin/documents/${documentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    if (selectedUserId) await loadDetail(selectedUserId);
  };

  const handleDocumentReRequest = async (documentId: string) => {
    await fetchAdminJson(`/api/admin/documents/${documentId}/request-reupload`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (selectedUserId) await loadDetail(selectedUserId);
  };

  const handleDocumentUpload = async (documentId: string, file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch(`/api/admin/documents/${documentId}/upload`, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      body: formData,
    });
    if (!response.ok) {
      const json = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(json?.error?.trim() || 'Non siamo riusciti a caricare il documento.');
    }
    if (selectedUserId) await loadDetail(selectedUserId);
  };

  // Crea un nuovo documento per il cliente selezionato caricandolo dal gestionale
  // (liberatoria firmata oppure un lato del documento di identità).
  const createUserDocument = async (
    file: File,
    options: { kind: 'WAIVER_SIGNED' | 'ID_DOCUMENT'; side?: 'FRONT' | 'BACK' }
  ) => {
    if (!selectedUserId) return;
    const formData = new FormData();
    formData.append('file', file);
    formData.append('kind', options.kind);
    if (options.side) formData.append('side', options.side);
    const response = await fetch(`/api/admin/users/${selectedUserId}/documents`, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      body: formData,
    });
    if (!response.ok) {
      const json = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(json?.error?.trim() || 'Non siamo riusciti a caricare il documento.');
    }
    await loadDetail(selectedUserId);
  };

  const handleWaiverUpload = async (file: File) => {
    setWaiverUploadBusy(true);
    setError(null);
    try {
      await createUserDocument(file, { kind: 'WAIVER_SIGNED' });
    } catch (err) {
      setError(humanizeErrorMessage(err, 'Non siamo riusciti a caricare la liberatoria.'));
    } finally {
      setWaiverUploadBusy(false);
    }
  };

  // Documento di identità caricato dallo staff per un lato ancora mancante.
  const handleIdentityUpload = async (side: 'FRONT' | 'BACK', file: File) => {
    setError(null);
    try {
      await createUserDocument(file, { kind: 'ID_DOCUMENT', side });
    } catch (err) {
      setError(humanizeErrorMessage(err, 'Non siamo riusciti a caricare il documento di identità.'));
    }
  };

  const handleBookingStatus = async (item: AdminAgendaItem, status: BookingStatus | ServiceStatus) => {
    const kind = item.kind === 'SERVICE_SLOT' ? 'service-slot' : 'pensione';
    await fetchAdminJson(`/api/admin/bookings/${kind}/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    if (selectedUserId) await loadDetail(selectedUserId);
  };

  const handleUnlockServicePass = async (passId: string) => {
    if (!selectedUserId) return;
    await fetchAdminJson(`/api/admin/users/${selectedUserId}/passes/${passId}/unlock`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    await loadDetail(selectedUserId);
  };

  const handleRemoveServicePass = async (passId: string) => {
    if (!selectedUserId) return;
    const ok = await confirm({
      keyword: 'ELIMINA',
      title: 'Annulla pacchetto',
      message: 'Il pacchetto/credito del cliente verrà annullato.',
    });
    if (!ok) return;
    await fetchAdminJson(`/api/admin/users/${selectedUserId}/passes/${passId}`, { method: 'DELETE' });
    await loadDetail(selectedUserId);
  };

  const handleSoftDeleteUser = async () => {
    if (!selectedUserId) return;
    const ok = await confirm({
      keyword: 'ELIMINA',
      title: 'Elimina cliente',
      message:
        'Il cliente verrà spostato tra gli eliminati: non potrà più accedere. Cani, prenotazioni e pagamenti restano consultabili; email e microchip vengono liberati, così può registrarsi di nuovo (anche con gli stessi dati).',
    });
    if (!ok) return;
    setUserActionBusy(true);
    try {
      await fetchAdminJson(`/api/admin/users/${selectedUserId}`, { method: 'DELETE' });
      setSelectedUserId(null);
      await loadUsers();
    } catch (err) {
      setError(humanizeErrorMessage(err, 'Non siamo riusciti a eliminare il cliente.'));
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleTogglePensioneBlock = async () => {
    if (!selectedUserId || !detail) return;
    const nextBlocked = !detail.pensioneBlocked;
    if (nextBlocked) {
      const ok = await confirm({
        keyword: 'MODIFICA',
        title: 'Blocca prenotazioni pensione',
        message:
          'Il cliente non potrà più prenotare la pensione dall’app: per qualsiasi periodo vedrà l’avviso che è tutto pieno. Puoi sempre creare tu una prenotazione dal gestionale.',
        confirmLabel: 'Blocca',
      });
      if (!ok) return;
    }
    setUserActionBusy(true);
    try {
      await fetchAdminJson(`/api/admin/users/${selectedUserId}/pensione-block`, {
        method: 'POST',
        body: JSON.stringify({ blocked: nextBlocked }),
      });
      setDetail((current) =>
        current && current.userId === selectedUserId
          ? { ...current, pensioneBlocked: nextBlocked, pensioneBlockNotes: nextBlocked ? current.pensioneBlockNotes : null }
          : current
      );
    } catch (err) {
      setError(
        humanizeErrorMessage(
          err,
          nextBlocked ? 'Non siamo riusciti a bloccare il cliente.' : 'Non siamo riusciti a sbloccare il cliente.'
        )
      );
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleRestoreUser = async () => {
    if (!selectedUserId) return;
    setUserActionBusy(true);
    try {
      const result = await fetchAdminJson<{ ok: boolean; warnings?: string[] }>(
        `/api/admin/users/${selectedUserId}/restore`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        }
      );
      setSelectedUserId(null);
      await loadUsers();
      if (result?.warnings?.length) {
        setError(`Cliente ripristinato, ma: ${result.warnings.join(' ')}`);
      }
    } catch (err) {
      setError(humanizeErrorMessage(err, 'Non siamo riusciti a ripristinare il cliente.'));
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleHardDeleteUser = async () => {
    if (!selectedUserId) return;
    const ok = await confirm({
      keyword: 'ELIMINA',
      title: 'Eliminazione definitiva',
      message: 'Account, cani, prenotazioni e documenti verranno cancellati in modo irreversibile.',
      confirmLabel: 'Elimina definitivamente',
    });
    if (!ok) return;
    setUserActionBusy(true);
    try {
      await fetchAdminJson(`/api/admin/users/${selectedUserId}/hard-delete`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setSelectedUserId(null);
      await loadUsers();
    } catch (err) {
      setError(humanizeErrorMessage(err, 'Non siamo riusciti a eliminare definitivamente il cliente.'));
    } finally {
      setUserActionBusy(false);
    }
  };

  const openSettle = () => {
    setSettleError(null);
    setSettleAmount(walletDue > 0 ? walletDue.toFixed(2) : '0');
    setSettleOpen(true);
  };

  const handleSettleWallet = async () => {
    if (!selectedUserId) return;
    const amount = Number(String(settleAmount).replace(',', '.'));
    if (!Number.isFinite(amount) || amount < 0) {
      setSettleError('Inserisci un importo valido.');
      return;
    }
    setSettleSubmitting(true);
    setSettleError(null);
    try {
      await fetchAdminJson(`/api/admin/users/${selectedUserId}/settle`, {
        method: 'POST',
        body: JSON.stringify({ amountEur: amount }),
      });
      setSettleOpen(false);
      await loadDetail(selectedUserId);
    } catch (err) {
      setSettleError(humanizeErrorMessage(err, 'Impossibile registrare il pagamento.'));
    } finally {
      setSettleSubmitting(false);
    }
  };

  // Documenti del cliente. La scheda "Documento di identità" è sempre presente,
  // anche senza file caricati, così lo staff può aggiungerne uno dal gestionale.
  const documentEntries: AdminDocumentEntry[] = (() => {
    const entries = groupAdminDocuments(detail?.documents ?? []);
    if (!selectedUserId || entries.some((entry) => entry.type === 'identity')) return entries;
    return [
      {
        type: 'identity' as const,
        key: `id-${selectedUserId}`,
        userId: selectedUserId,
        ownerName: null,
        front: null,
        back: null,
      },
      ...entries,
    ];
  })();

  // Scheda dettaglio del cliente selezionato. Renderizzata in un solo punto
  // (inline sotto l'utente su mobile, oppure nella colonna destra su desktop),
  // così i modali restano un'unica istanza.
  const detailNode = (
    <div className="admin-blocks min-w-0 space-y-4">
      {error ? <div className="ui-error">{error}</div> : null}
      {detailState === 'loading' ? (
        <LoadingCard label="Caricamento dettaglio utente..." />
      ) : detailState === 'error' || !detail ? (
        <EmptyCard
          label={
            canManage
              ? 'Seleziona un cliente per vedere saldo, dati, cani, prenotazioni e documenti.'
              : 'Seleziona un cliente per vedere nome, cognome e cani collegati.'
          }
        />
      ) : (
        <>
          <Card>
            <CardContent className="space-y-3">
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div className="space-y-1">
                  <h2 className="ui-title">
                    {detail.profile?.first_name || detail.profile?.last_name
                      ? `${detail.profile?.first_name ?? ''} ${detail.profile?.last_name ?? ''}`.trim()
                      : 'Cliente'}
                  </h2>
                  {canManage && detail.profile?.email ? <div className="ui-muted">{detail.profile.email}</div> : null}
                  <div className="flex flex-wrap gap-2">
                    {isCompanyDetail ? <span className="ui-accentPill">Azienda</span> : null}
                    {!isCompanyDetail ? <span className="ui-accentPill">{registeredDogs.length} cani</span> : null}
                    {canManage ? <span className="ui-accentPill">{detail.activeTimeline.length} prenotazioni attive</span> : null}
                    {canManage ? <span className="ui-accentPill">{detail.historyTimeline.length} storico</span> : null}
                    {canManage && detail.pensioneBlocked ? (
                      <span className="ui-accentPill" title="Il cliente vede sempre la pensione al completo">
                        Pensione bloccata
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {detail.staffRole ? <span className="ui-accentPill">{getAdminRoleLabel(detail.staffRole)}</span> : null}
                  {canManage && isDeletedMode ? (
                    <>
                      <Button variant="secondary" className="ui-btnCompact" disabled={userActionBusy} onClick={() => void handleRestoreUser()}>
                        Ripristina
                      </Button>
                      <Button variant="danger" className="ui-btnCompact" disabled={userActionBusy} onClick={() => void handleHardDeleteUser()}>
                        Elimina definitivamente
                      </Button>
                    </>
                  ) : null}
                  {canManage && !isDeletedMode ? (
                    <Button variant="secondary" className="ui-btnCompact" onClick={() => setBookingModalOpen(true)}>
                      Crea prenotazione
                    </Button>
                  ) : null}
                  {canManage && !isDeletedMode ? (
                    <Button
                      variant="secondary"
                      className="ui-btnCompact"
                      disabled={userActionBusy}
                      onClick={() => void handleTogglePensioneBlock()}
                    >
                      {detail.pensioneBlocked ? 'Sblocca pensione' : 'Blocca pensione'}
                    </Button>
                  ) : null}
                  {canManage && !isDeletedMode ? (
                    <Button variant="danger" className="ui-btnCompact" disabled={userActionBusy} onClick={() => void handleSoftDeleteUser()}>
                      Elimina cliente
                    </Button>
                  ) : null}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-3">
              <SectionHeader
                title="Saldo e pagamenti"
                subtitle={
                  canManage
                    ? "Il saldo segue da solo i servizi del cliente. Conferma l'incasso per azzerarlo e sbloccare i pacchetti."
                    : 'Saldo dovuto dal cliente (sola lettura).'
                }
              />
              <div className="flex items-center justify-between gap-3">
                <div className="ui-body">
                  {walletDue < 0 ? 'Credito del cliente' : 'Saldo attuale'}:{' '}
                  <span className="font-[var(--font-weight-bold)]">€ {Math.abs(walletDue).toFixed(2)}</span>
                </div>
                {canManage ? (
                  <button
                    type="button"
                    className="ui-btn ui-btnTone-primary ui-btnCompact"
                    disabled={walletDue <= 0}
                    onClick={openSettle}
                  >
                    Segna come pagato
                  </button>
                ) : null}
              </div>
              {canManage && selectedUserId ? (
                <WalletLedgerPanel userId={selectedUserId} onChanged={() => void loadDetail(selectedUserId)} />
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-3">
              <SectionHeader title="Dati da completare" subtitle="Informazioni obbligatorie mancanti per le prenotazioni." />
              {detail.ownerMissing.length ? (
                <div className="ui-body">{detail.ownerMissing.join(', ')}</div>
              ) : (
                <div className="ui-muted">Nessun dato obbligatorio mancante per il cliente.</div>
              )}
            </CardContent>
          </Card>

          {canManage ? (
            <ProfileDetails
              userEmail={detail.profile?.email ?? ''}
              profile={detail.profile}
              profileEditing={profileEditing}
              profileForm={profileForm}
              savingProfile={savingProfile}
              canEdit={canManage}
              onChangeText={(field, value) =>
                setProfileForm((current) => {
                  const next = { ...current, [field]: value };
                  if (current.dog_address_same_as_home) {
                    if (field === 'address_line') next.dog_address_line = value;
                    if (field === 'city') next.dog_city = value;
                    if (field === 'zip_code') next.dog_zip_code = value;
                    if (field === 'province') next.dog_province = value;
                  }
                  return next;
                })
              }
              onToggle={(field, value) =>
                setProfileForm((current) => {
                  const next = { ...current, [field]: value };
                  if (field === 'dog_address_same_as_home' && value) {
                    next.dog_address_line = current.address_line;
                    next.dog_city = current.city;
                    next.dog_zip_code = current.zip_code;
                    next.dog_province = current.province;
                  }
                  return next;
                })
              }
              onSubmit={saveProfile}
              submitError={profileSaveError}
              canManageAccount={canManage}
              onChangeAccountType={(value) =>
                setProfileForm((current) => ({ ...current, account_type: value }))
              }
              onStartEdit={async () => {
                const ok = await confirm({
                  keyword: 'MODIFICA',
                  title: 'Modifica informazioni cliente',
                  message: 'Stai per modificare i dati anagrafici e di contatto del cliente.',
                });
                if (ok) setProfileEditing(true);
              }}
              onCancelEdit={() => {
                setProfileSaveError(null);
                setProfileEditing(false);
                setProfileForm(initProfileForm(detail.profile));
              }}
            />
          ) : null}

          <Card>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <SectionHeader
                  title="Pet registrati"
                  subtitle={
                    isCompanyDetail
                      ? 'Azienda: i cani delle prenotazioni non vanno registrati (li trovi nelle singole prenotazioni).'
                      : 'Pet (cani, gatti, altro) collegati a questo cliente.'
                  }
                />
                {canManage ? (
                  <Button variant="secondary" className="ui-btnCompact shrink-0" onClick={() => setAddingDog(true)}>
                    Aggiungi pet
                  </Button>
                ) : null}
              </div>
              {registeredDogs.length ? (
                <div className="grid gap-3 md:grid-cols-2">
                  {registeredDogs.map((dog) => (
                    <Card key={dog.id} className="admin-listCard">
                      <CardContent className="space-y-1">
                        <button type="button" className="w-full text-left" onClick={() => setSelectedDogId(dog.id)}>
                          <div className="ui-body font-[var(--font-weight-semibold)] underline-offset-2 hover:underline">{dog.name}</div>
                          <div className="ui-muted">
                            {petSpeciesLabel(dog.species, dog.species_other)} · {dog.breed ?? 'Razza non specificata'}
                          </div>
                          <div className="ui-muted">Microchip: {dog.microchip ?? (dog.archived_microchip ? `${dog.archived_microchip} (archiviato)` : '—')}</div>
                        </button>
                        {buildRequiredDogMissing(dog).length ? (
                          <div className="ui-muted">Dati mancanti: {buildRequiredDogMissing(dog).join(', ')}</div>
                        ) : null}
                        {canManage ? (
                          <div className="pt-1">
                            <Button
                              variant="secondary"
                              className="ui-btnCompact"
                              onClick={async () => {
                                const ok = await confirm({
                                  keyword: 'MODIFICA',
                                  title: `Modifica ${dog.name}`,
                                  message: `Stai per modificare i dati di questo pet (${petSpeciesLabel(dog.species, dog.species_other).toLowerCase()}).`,
                                });
                                if (ok) setEditingDog(dog);
                              }}
                            >
                              Modifica pet
                            </Button>
                          </div>
                        ) : null}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              ) : (
                <EmptyCard label="Nessun pet registrato." />
              )}
            </CardContent>
          </Card>

          {canManage ? (
            <>
              <Card>
                <CardContent className="space-y-3">
                  <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                    <SectionHeader title="Documenti" subtitle="Stato verifiche documento e liberatoria." />
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <input
                        ref={waiverFileInputRef}
                        type="file"
                        accept="application/pdf,image/jpeg,image/png,image/webp"
                        className="sr-only"
                        onChange={(event) => {
                          const file = event.target.files?.[0] ?? null;
                          event.target.value = '';
                          if (file) void handleWaiverUpload(file);
                        }}
                      />
                      <Button
                        variant="secondary"
                        className="ui-btnCompact"
                        onClick={() => {
                          if (selectedUserId) window.open(`/admin/print/waiver/${selectedUserId}`, '_blank');
                        }}
                      >
                        Stampa liberatoria
                      </Button>
                      <Button
                        variant="secondary"
                        className="ui-btnCompact"
                        disabled={waiverUploadBusy}
                        onClick={() => waiverFileInputRef.current?.click()}
                      >
                        {waiverUploadBusy ? 'Caricamento…' : 'Carica liberatoria firmata'}
                      </Button>
                    </div>
                  </div>
                  <div className="space-y-3">
                    {documentEntries.map((entry) =>
                      entry.type === 'identity' ? (
                        <IdentityDocumentCard
                          key={entry.key}
                          entry={entry}
                          canManage={canManage}
                          onDecision={handleDocumentDecision}
                          onReRequest={handleDocumentReRequest}
                          onUpload={handleDocumentUpload}
                          onCreate={handleIdentityUpload}
                        />
                      ) : (
                        <DocumentCard
                          key={entry.key}
                          document={entry.record}
                          canManage={canManage}
                          onDecision={(status) => handleDocumentDecision(entry.record.id, status)}
                          onReRequest={() => handleDocumentReRequest(entry.record.id)}
                          onUpload={(file) => handleDocumentUpload(entry.record.id, file)}
                        />
                      )
                    )}
                  </div>
                </CardContent>
              </Card>
            </>
          ) : null}

          <Card>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <SectionHeader title="Pacchetti e crediti" subtitle="Pass attivi, consumati o scaduti collegati al cliente." />
                {canManage ? (
                  <Button variant="secondary" className="ui-btnCompact shrink-0" onClick={() => setAssignOpen(true)}>
                    Assegna pacchetto
                  </Button>
                ) : null}
              </div>
              {detail.servicePasses.length ? (
                <div className="grid gap-3 md:grid-cols-2">
                  {detail.servicePasses.map((servicePass) => (
                    <Card key={servicePass.id} className="admin-listCard">
                      <CardContent className="space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="ui-body font-[var(--font-weight-semibold)]">
                              {getAdminServiceLabel(
                                servicePass.service_type as AdminServiceKey,
                                servicePass.service_type,
                                servicePass.service_variant
                              )}
                            </div>
                            <div className="ui-muted">Acquistato il {formatDateTime(servicePass.purchased_at)}</div>
                          </div>
                          <span className="ui-accentPill">{formatServicePassStatusLabel(servicePass.status)}</span>
                        </div>
                        <div className="ui-body">
                          Crediti: {servicePass.credits_total - servicePass.credits_used}/{servicePass.credits_total}
                        </div>
                        {servicePass.expires_at ? (
                          <div className="ui-muted">Scadenza: {formatDateTime(servicePass.expires_at)}</div>
                        ) : null}
                        {servicePass.status === 'LOCKED' ? (
                          <div className="ui-muted">Pagamento registrato ma pacchetto non ancora sbloccato.</div>
                        ) : null}
                        {servicePass.unlocked_at ? (
                          <div className="ui-muted">Sbloccato il {formatDateTime(servicePass.unlocked_at)}</div>
                        ) : null}
                        {canManage ? (
                          <div className="flex flex-wrap gap-2 pt-1">
                            {servicePass.status === 'LOCKED' ? (
                              <Button
                                variant="secondary"
                                className="ui-btnCompact"
                                onClick={() => void handleUnlockServicePass(servicePass.id)}
                              >
                                Sblocca utilizzo
                              </Button>
                            ) : null}
                            {servicePass.status !== 'CANCELLED' ? (
                              <Button
                                variant="danger"
                                className="ui-btnCompact"
                                onClick={() => void handleRemoveServicePass(servicePass.id)}
                              >
                                Annulla
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              ) : (
                <EmptyCard label="Nessun pacchetto o credito associato." />
              )}
            </CardContent>
          </Card>

          {canManage ? (
            <>
              <Card>
                <CardContent className="space-y-3">
                  <SectionHeader title="Prenotazioni attive" subtitle="Tutte le prenotazioni correnti e future del cliente." />
                  {detail.activeTimeline.length ? (
                    <div className="space-y-3">
                      {detail.activeTimeline.map((item) => (
                        <TimelineCard
                          key={item.itemKey}
                          item={item}
                          canManage={canManage}
                          showUser={false}
                          onOpenDetail={() => setSelectedBooking(item)}
                          onStatusChange={(status) => handleBookingStatus(item, status)}
                        />
                      ))}
                    </div>
                  ) : (
                    <EmptyCard label="Nessuna prenotazione attiva." />
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardContent className="space-y-3">
                  <SectionHeader title="Storico" subtitle="Prenotazioni già concluse o passate del cliente." />
                  {detail.historyTimeline.length ? (
                    <div className="space-y-3">
                      {detail.historyTimeline.map((item) => (
                        <TimelineCard
                          key={item.itemKey}
                          item={item}
                          canManage={false}
                          showUser={false}
                          onOpenDetail={() => setSelectedBooking(item)}
                        />
                      ))}
                    </div>
                  ) : (
                    <EmptyCard label="Storico vuoto." />
                  )}
                </CardContent>
              </Card>
            </>
          ) : null}
        </>
      )}
    </div>
  );

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
          <Card>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <SectionHeader title="Clienti" subtitle="Elenco in ordine alfabetico. Cerca per nome, email, telefono, città, CF o dati cane." />
                {canManage ? (
                  <Button variant="primary" className="ui-btnCompact shrink-0" onClick={() => setCreateOpen(true)}>
                    Nuovo
                  </Button>
                ) : null}
              </div>

              <div className="flex flex-wrap gap-2">
                {MODE_TABS.map((tab) => {
                  if (tab.key === 'deleted' && !canManage) return null;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setMode(tab.key)}
                      className={cx('rounded-full px-3 py-1.5 ui-body ui-clickable', mode === tab.key && 'ui-clickable--selected')}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {!isDeletedMode ? (
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="ui-control ui-input"
                  placeholder="Cerca utenti e cani..."
                />
              ) : null}
            </CardContent>
          </Card>

          {listState === 'loading' ? <LoadingCard label="Caricamento clienti..." /> : null}
          {listState === 'error' ? <ErrorCard error={error ?? 'Errore clienti.'} onRetry={loadUsers} /> : null}
          {listState === 'ready' && items.length === 0 ? (
            <EmptyCard
              label={
                isDeletedMode
                  ? 'Nessun cliente eliminato.'
                  : mode === 'active'
                    ? 'Nessun cliente con prenotazioni attive.'
                    : mode === 'present'
                      ? 'Nessun cane presente in struttura oggi.'
                      : 'Nessun cliente trovato.'
              }
            />
          ) : null}

          {items.map((item) => (
            <Fragment key={item.userId}>
              <button
                type="button"
                onClick={() => setSelectedUserId(item.userId)}
                className={cx('min-w-0 w-full text-left', selectedUserId === item.userId && 'admin-selectedCard')}
              >
                <Card className="admin-listCard overflow-hidden">
                  <CardContent className="space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="ui-body font-[var(--font-weight-semibold)] truncate">{item.fullName}</div>
                        <div className="ui-muted truncate">
                          {canManage
                            ? item.email ?? (item.dogNames.length ? item.dogNames.join(', ') : 'Nessun dato aggiuntivo')
                            : item.dogNames.length
                              ? item.dogNames.join(', ')
                              : 'Nessun cane registrato'}
                        </div>
                      </div>
                      {item.staffRole ? <span className="ui-accentPill">{item.staffRole}</span> : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <span className="ui-accentPill">{item.dogsCount} cani</span>
                      {canManage && !isDeletedMode ? <span className="ui-accentPill">{item.activeBookings} attive</span> : null}
                      {canManage && item.pendingDocuments > 0 ? (
                        <span className="ui-accentPill">{item.pendingDocuments} documenti</span>
                      ) : null}
                      {item.walletDue > 0 ? (
                        <span className="ui-accentPill ui-accentPill--saldo">Saldo € {item.walletDue.toFixed(2)}</span>
                      ) : null}
                    </div>
                  </CardContent>
                </Card>
              </button>

              {!isDesktop && selectedUserId === item.userId ? detailNode : null}
            </Fragment>
          ))}
        </div>

        {isDesktop ? detailNode : null}
      </div>

      <DogDetailModal
        key={selectedDogId ?? 'users-dog-detail-empty'}
        dogId={selectedDogId}
        open={Boolean(selectedDogId)}
        onClose={() => setSelectedDogId(null)}
        canManage={canManage}
      />
      <DogEditModal
        key={editingDog ? `edit-${editingDog.id}` : 'users-dog-edit-empty'}
        open={Boolean(editingDog)}
        mode="edit"
        dog={editingDog}
        onClose={() => setEditingDog(null)}
        onSaved={() => {
          if (selectedUserId) void loadDetail(selectedUserId);
        }}
      />
      <DogEditModal
        open={addingDog}
        mode="create"
        ownerId={selectedUserId}
        onClose={() => setAddingDog(false)}
        onSaved={() => {
          if (selectedUserId) void loadDetail(selectedUserId);
        }}
      />
      <AssignPassModal
        open={assignOpen}
        userId={selectedUserId}
        onClose={() => setAssignOpen(false)}
        onAssigned={() => {
          if (selectedUserId) void loadDetail(selectedUserId);
        }}
      />
      <CreatePensioneBookingModal
        open={bookingModalOpen}
        userId={selectedUserId}
        userName={
          `${detail?.profile?.first_name ?? ''} ${detail?.profile?.last_name ?? ''}`.trim() || 'Cliente'
        }
        onClose={() => setBookingModalOpen(false)}
        onCreated={() => {
          if (selectedUserId) void loadDetail(selectedUserId);
        }}
      />
      <BookingDetailModal
        key={selectedBooking ? `${selectedBooking.kind}-${selectedBooking.id}` : 'users-booking-detail-empty'}
        item={selectedBooking}
        open={Boolean(selectedBooking)}
        onClose={() => setSelectedBooking(null)}
        canManage={canManage}
        onDeleted={() => {
          if (selectedUserId) void loadDetail(selectedUserId);
        }}
      />

      <Modal open={settleOpen} title="Conferma pagamento" onClose={() => setSettleOpen(false)}>
        <div className="space-y-4">
          <div className="ui-muted">
            Saldo da pagare: <span className="font-[var(--font-weight-bold)]">€ {walletDue.toFixed(2)}</span>. Conferma
            l&apos;importo effettivamente incassato. Se incassi meno del saldo la differenza viene registrata come
            sconto; se incassi di più resta come credito. Le prenotazioni risultano pagate e i pacchetti in attesa
            vengono sbloccati.
          </div>
          <div className="space-y-1">
            <label className="ui-muted">Importo incassato (€)</label>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={settleAmount}
              onChange={(event) => setSettleAmount(event.target.value)}
              className="ui-control ui-input"
            />
          </div>
          {settleError ? <div className="ui-error">{settleError}</div> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="ui-btn ui-btnTone-secondary ui-btnCompact"
              onClick={() => setSettleOpen(false)}
              disabled={settleSubmitting}
            >
              Annulla
            </button>
            <button
              type="button"
              className="ui-btn ui-btnTone-primary ui-btnCompact"
              onClick={() => void handleSettleWallet()}
              disabled={settleSubmitting}
            >
              {settleSubmitting ? 'Registrazione…' : 'Conferma pagamento'}
            </button>
          </div>
        </div>
      </Modal>

      <CreateUserModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={async (userId) => {
          setMode('all');
          await loadUsers();
          setSelectedUserId(userId);
        }}
      />
    </>
  );
}
