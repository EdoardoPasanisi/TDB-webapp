'use client';

// Editor dei cani "ospite" per i profili aziendali: l'azienda non registra i cani,
// indica solo quanti sono e (facoltativo) nome, specie e taglia di ciascuno.
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import {
  GUEST_DOG_SIZES,
  MAX_GUEST_DOGS,
  guestDogDefaultName,
  type GuestDogInput,
} from '@/lib/bookings/guestDogTypes';

type Props = {
  guests: GuestDogInput[];
  onAdd: () => void;
  onRemove: (guestId: string) => void;
  onUpdate: (guestId: string, patch: Partial<Pick<GuestDogInput, 'name' | 'species' | 'size_category'>>) => void;
  /** Pensione: specie (cane/gatto) e taglia (serve per la toelettatura). Asilo: solo nome. */
  showSpeciesAndSize?: boolean;
  title?: string;
  subtitle?: string;
};

export function GuestDogsEditor({
  guests,
  onAdd,
  onRemove,
  onUpdate,
  showSpeciesAndSize = true,
  title = 'Cani della prenotazione',
  subtitle = 'Non serve registrarli: indica quanti sono. Nome e taglia sono facoltativi.',
}: Props) {
  return (
    <div className="space-y-3 ui-minw0">
      <div className="ui-minw0">
        <div className="ui-h2">{title}</div>
        <div className="ui-muted mt-1">{subtitle}</div>
      </div>

      <div className="space-y-3 ui-minw0">
        {guests.map((guest, index) => (
          <div key={guest.id} className="ui-card p-4 space-y-3 ui-minw0">
            <div className="flex items-center justify-between gap-3">
              <div className="ui-body font-[var(--font-weight-semibold)]">{guestDogDefaultName(index)}</div>
              {guests.length > 1 ? (
                <Button type="button" variant="secondary" className="ui-btnCompact" onClick={() => onRemove(guest.id)}>
                  Rimuovi
                </Button>
              ) : null}
            </div>

            <div className={showSpeciesAndSize ? 'grid grid-cols-1 sm:grid-cols-3 gap-3' : 'grid grid-cols-1 gap-3'}>
              <Field label="Nome (facoltativo)">
                <input
                  type="text"
                  value={guest.name ?? ''}
                  maxLength={80}
                  onChange={(event) => onUpdate(guest.id, { name: event.target.value || null })}
                  className="ui-control ui-input"
                  placeholder={guestDogDefaultName(index)}
                />
              </Field>

              {showSpeciesAndSize ? (
                <>
                  <Field label="Specie">
                    <select
                      value={guest.species}
                      onChange={(event) =>
                        onUpdate(guest.id, { species: event.target.value === 'CAT' ? 'CAT' : 'DOG' })
                      }
                      className="ui-control ui-select"
                    >
                      <option value="DOG">Cane</option>
                      <option value="CAT">Gatto</option>
                    </select>
                  </Field>

                  <Field label="Taglia (facoltativa)">
                    <select
                      value={guest.size_category ?? ''}
                      onChange={(event) =>
                        onUpdate(guest.id, {
                          size_category: (event.target.value || null) as GuestDogInput['size_category'],
                        })
                      }
                      className="ui-control ui-select"
                    >
                      <option value="">Non so</option>
                      {GUEST_DOG_SIZES.map((size) => (
                        <option key={size.value} value={size.value}>
                          {size.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                </>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {guests.length < MAX_GUEST_DOGS ? (
        <Button type="button" variant="secondary" onClick={onAdd}>
          + Aggiungi cane
        </Button>
      ) : (
        <div className="ui-muted">Massimo {MAX_GUEST_DOGS} cani per prenotazione.</div>
      )}
    </div>
  );
}
