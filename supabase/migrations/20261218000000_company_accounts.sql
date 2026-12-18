-- Profili aziendali + cani "ospite".
--
-- Un'azienda (es. chi fa trasporto cani per conto dei propri clienti) non è proprietaria
-- dei cani che porta: prenota pensione/asilo senza registrarli e senza i dati anagrafici
-- richiesti ai privati (data di nascita, documento d'identità, ...).
--
-- profiles.account_type: 'PRIVATE' (default) | 'COMPANY'. Lo imposta solo lo staff
--   (il PATCH del profilo lato cliente non lo accetta).
--   Per le aziende: first_name = ragione sociale, last_name = referente (facoltativo),
--   vat_number = partita IVA. Così tutte le schermate che mostrano "nome cliente"
--   continuano a funzionare senza modifiche.
--
-- dogs.is_guest: cane creato al volo da una prenotazione aziendale (nome/taglia
--   facoltativi). Resta collegato all'azienda (owner_id) per prezzi, gestionale e
--   storico, ma non compare tra i "pet registrati" né nelle liste di selezione.

begin;

alter table public.profiles
  add column if not exists account_type text not null default 'PRIVATE',
  add column if not exists vat_number text;

alter table public.profiles
  drop constraint if exists profiles_account_type_check;
alter table public.profiles
  add constraint profiles_account_type_check
  check (account_type in ('PRIVATE', 'COMPANY'));

alter table public.dogs
  add column if not exists is_guest boolean not null default false;

create index if not exists idx_dogs_owner_guest on public.dogs (owner_id) where is_guest;

commit;
