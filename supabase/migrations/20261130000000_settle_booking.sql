-- "Segna pagata" sulla singola pensione.
-- Finora l'unico modo di registrare un incasso era "Segna come pagato" sul cliente, che
-- salda TUTTO il saldo in una volta. Ora lo staff può registrare il pagamento di una
-- sola pensione: le altre restano da pagare e il saldo scende solo dell'importo di
-- quella prenotazione.
--
-- Come il pagamento generale:
--   * il pagamento è una riga di payments (collegata alla prenotazione) + una riga
--     PAYMENT nel registro movimenti;
--   * se si incassa meno del dovuto della prenotazione, la differenza è uno sconto
--     (DISCOUNT); se si incassa di più, l'eccedenza resta come credito del cliente;
--   * la prenotazione diventa PAID e lo ricorda in payment_effects, così "Annulla"
--     nello storico movimenti (void_payment) funziona senza modifiche.
-- Non c'è il "doppio storno" del vecchio pulsante: l'addebito della prenotazione resta,
-- è il pagamento a compensarlo; un successivo "Segna come pagato" sul cliente legge il
-- saldo già ridotto.

begin;

alter table public.payments
  add column if not exists booking_id uuid references public.bookings(id) on delete set null;
create index if not exists payments_booking_id_idx on public.payments (booking_id) where booking_id is not null;

create or replace function public.settle_booking(
  p_booking_id uuid,
  p_amount_eur numeric,
  p_staff_id uuid
)
returns public.payments
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_booking public.bookings%rowtype;
  v_due numeric;
  v_balance_before numeric;
  v_amount numeric;
  v_label text;
  v_payment public.payments%rowtype;
begin
  if not public.is_manage_staff(p_staff_id) then
    raise exception 'Chi registra il pagamento non fa parte dello staff';
  end if;

  select * into v_booking from public.bookings where id = p_booking_id for update;
  if not found then
    raise exception 'Prenotazione non trovata';
  end if;
  if v_booking.service_type <> 'PENSIONE' then
    raise exception 'Solo le prenotazioni pensione si possono segnare pagate singolarmente';
  end if;
  if v_booking.status = 'PAID' then
    raise exception 'La prenotazione risulta già pagata';
  end if;
  if v_booking.status not in ('CONFIRMED', 'COMPLETED') then
    raise exception 'Si possono segnare pagate solo prenotazioni confermate o concluse';
  end if;

  -- Stesso lock di settle_user_wallet: niente due incassi in parallelo sullo stesso saldo.
  perform 1 from public.profiles where user_id = v_booking.user_id for update;
  if not found then
    raise exception 'Profilo utente non trovato';
  end if;

  select coalesce(sum(amount_eur), 0) into v_due
  from public.wallet_entries
  where user_id = v_booking.user_id
    and kind = 'CHARGE'
    and source_type = 'BOOKING'
    and source_id = v_booking.id;

  select coalesce(sum(amount_eur), 0) into v_balance_before
  from public.wallet_entries where user_id = v_booking.user_id;

  v_amount := round(greatest(0, coalesce(p_amount_eur, 0)), 2);
  v_label := public.wallet_booking_label(v_booking.start_date, v_booking.end_date);

  insert into public.payments (user_id, amount_eur, balance_before, created_by, booking_id)
  values (v_booking.user_id, v_amount, v_balance_before, p_staff_id, v_booking.id)
  returning * into v_payment;

  if v_amount > 0 then
    insert into public.wallet_entries (user_id, amount_eur, kind, source_type, source_id, label, created_by)
    values (v_booking.user_id, -v_amount, 'PAYMENT', 'PAYMENT', v_payment.id,
            'Pagamento ' || v_label, p_staff_id);
  end if;

  if v_due > v_amount then
    insert into public.wallet_entries (user_id, amount_eur, kind, source_type, source_id, label, created_by)
    values (v_booking.user_id, -(v_due - v_amount), 'DISCOUNT', 'PAYMENT', v_payment.id,
            'Sconto al pagamento: ' || v_label, p_staff_id);
  end if;

  insert into public.payment_effects (payment_id, target_type, target_id, previous_status)
  values (v_payment.id, 'BOOKING', v_booking.id, v_booking.status);

  update public.bookings set status = 'PAID' where id = v_booking.id;

  return v_payment;
end;
$function$;

revoke all on function public.settle_booking(uuid, numeric, uuid) from public, anon, authenticated;
grant execute on function public.settle_booking(uuid, numeric, uuid) to service_role;

commit;
