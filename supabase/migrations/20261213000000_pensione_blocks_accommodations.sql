-- Blocco pensione per tipo di alloggio.
-- Oltre a "tutti" (ALL) e "per razze" (BREEDS), lo staff può chiudere uno o più alloggi
-- (es. Chalet, Hotel) per un giorno o un periodo: scope = ACCOMMODATIONS, chiavi in
-- `accommodations` (pensione_accommodations.key). Gli altri alloggi restano prenotabili.

begin;

alter table public.pensione_blocks
  add column if not exists accommodations text[] not null default '{}';

-- Il vecchio CHECK su scope (inline, nome generato) va tolto qualunque nome abbia.
do $$
declare
  v_name text;
begin
  for v_name in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.pensione_blocks'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%scope%'
      and pg_get_constraintdef(c.oid) not ilike '%array_length%'
  loop
    execute format('alter table public.pensione_blocks drop constraint %I', v_name);
  end loop;
end;
$$;

alter table public.pensione_blocks
  add constraint pensione_blocks_scope_check
  check (scope in ('ALL', 'BREEDS', 'ACCOMMODATIONS'));

alter table public.pensione_blocks
  drop constraint if exists pensione_blocks_breeds_check;
alter table public.pensione_blocks
  add constraint pensione_blocks_breeds_check
  check (scope <> 'BREEDS' or array_length(breeds, 1) >= 1);

alter table public.pensione_blocks
  drop constraint if exists pensione_blocks_accommodations_check;
alter table public.pensione_blocks
  add constraint pensione_blocks_accommodations_check
  check (scope <> 'ACCOMMODATIONS' or array_length(accommodations, 1) >= 1);

commit;
