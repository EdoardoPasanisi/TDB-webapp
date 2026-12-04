-- Dati eliminati che non devono bloccare nuovi cani / nuovi account.
--
-- Problema: il soft-delete di un cliente (gestionale → "Utenti eliminati") e l'archiviazione
-- di un cane lasciavano "occupati" i dati unici:
--   * il microchip (vincolo dogs_microchip_key) → impossibile registrare lo stesso cane
--     su un nuovo account o ricrearlo dopo averlo archiviato;
--   * l'email di accesso e il login Google/Apple → impossibile registrarsi di nuovo.
--
-- Soluzione (i dati storici restano: prenotazioni, pagamenti, saldo, cani):
--   * dogs.archived_microchip conserva il chip di un cane archiviato o di un cliente
--     eliminato; dogs.microchip torna libero;
--   * profiles.deleted_auth_email conserva l'email di accesso originale; l'app (service
--     role) sostituisce l'email in auth con un indirizzo fittizio;
--   * i collegamenti Google/Apple (auth.identities) del cliente eliminato vengono rimossi:
--     al ripristino, rientrando con Google/Apple, Supabase li ricollega in automatico
--     perché l'email torna quella vera.

begin;

alter table public.dogs
  add column if not exists archived_microchip text;

alter table public.profiles
  add column if not exists deleted_auth_email text;

-- Cane archiviato (is_active = false) → il microchip si sposta in archived_microchip.
create or replace function public.dogs_release_microchip_on_archive()
returns trigger
language plpgsql
as $$
begin
  if new.is_active is false and new.microchip is not null then
    new.archived_microchip := new.microchip;
    new.microchip := null;
  end if;
  return new;
end;
$$;

drop trigger if exists dogs_release_microchip_on_archive on public.dogs;
create trigger dogs_release_microchip_on_archive
  before update of is_active, microchip on public.dogs
  for each row
  execute function public.dogs_release_microchip_on_archive();

-- Soft-delete / ripristino di un cliente: parte database.
-- Ritorna:
--   eliminazione → { "auth_email": <email originale> }
--   ripristino   → { "auth_email": <email da rimettere>, "chip_conflicts": [<nomi cani>] }
-- L'email in auth.users la cambia l'app tramite l'admin API (vedi lib/admin/management.ts).
create or replace function public.set_user_soft_deleted(p_user_id uuid, p_deleted boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_auth_email text;
  v_saved_email text;
  v_conflicts text[] := '{}';
begin
  if not exists (select 1 from public.profiles where user_id = p_user_id) then
    raise exception 'Utente non trovato.';
  end if;

  if p_deleted then
    select email into v_auth_email from auth.users where id = p_user_id;

    update public.profiles
    set deleted_at = coalesce(deleted_at, now()),
        -- Non sovrascrivere l'email salvata se l'utente era già eliminato (email già fittizia).
        deleted_auth_email = coalesce(deleted_auth_email, v_auth_email)
    where user_id = p_user_id
    returning deleted_auth_email into v_saved_email;

    update public.dogs
    set archived_microchip = microchip,
        microchip = null
    where owner_id = p_user_id
      and microchip is not null;

    delete from auth.identities
    where user_id = p_user_id
      and provider not in ('email', 'phone');

    return jsonb_build_object('auth_email', v_saved_email);
  end if;

  update public.profiles
  set deleted_at = null
  where user_id = p_user_id
  returning deleted_auth_email into v_saved_email;

  -- Rimette i microchip dei cani attivi, se nel frattempo nessun altro li ha usati.
  -- (I cani archiviati prima dell'eliminazione restano archiviati col chip in archivio.)
  select coalesce(array_agg(d.name order by d.name), '{}') into v_conflicts
  from public.dogs d
  where d.owner_id = p_user_id
    and d.is_active is not false
    and d.microchip is null
    and d.archived_microchip is not null
    and exists (
      select 1 from public.dogs o
      where o.microchip = d.archived_microchip and o.id <> d.id
    );

  update public.dogs d
  set microchip = d.archived_microchip,
      archived_microchip = null
  where d.owner_id = p_user_id
    and d.is_active is not false
    and d.microchip is null
    and d.archived_microchip is not null
    and not exists (
      select 1 from public.dogs o
      where o.microchip = d.archived_microchip and o.id <> d.id
    );

  return jsonb_build_object('auth_email', v_saved_email, 'chip_conflicts', to_jsonb(v_conflicts));
end;
$$;

revoke all on function public.set_user_soft_deleted(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_user_soft_deleted(uuid, boolean) to service_role;

-- Pregresso: cani già archiviati con il chip ancora "occupato".
update public.dogs
set archived_microchip = microchip,
    microchip = null
where is_active is false
  and microchip is not null;

-- Pregresso: clienti già eliminati → chip liberati, email originale salvata, Google/Apple scollegati.
-- (L'email in auth va sostituita a parte con l'admin API: deleted-<id>@deleted.tenutadelbarone.invalid.)
update public.profiles p
set deleted_auth_email = u.email
from auth.users u
where u.id = p.user_id
  and p.deleted_at is not null
  and p.deleted_auth_email is null;

update public.dogs d
set archived_microchip = d.microchip,
    microchip = null
from public.profiles p
where p.user_id = d.owner_id
  and p.deleted_at is not null
  and d.microchip is not null;

delete from auth.identities i
using public.profiles p
where p.user_id = i.user_id
  and p.deleted_at is not null
  and i.provider not in ('email', 'phone');

commit;
