// Tipi e costanti condivisi client/server per i cani "ospite" delle aziende
// (vedi lib/bookings/guestDogs.ts, solo server).
import type { DogSize } from '@/data/dogBreeds';

export type GuestDogSpecies = 'DOG' | 'CAT';

export type GuestDogInput = {
  id: string;
  name: string | null;
  species: GuestDogSpecies;
  size_category: DogSize | null;
};

export const MAX_GUEST_DOGS = 20;

export const GUEST_DOG_SIZES: Array<{ value: DogSize; label: string }> = [
  { value: 'toy', label: 'Toy' },
  { value: 'piccola', label: 'Piccola' },
  { value: 'media', label: 'Media' },
  { value: 'grande', label: 'Grande' },
  { value: 'gigante', label: 'Gigante' },
];

export function guestDogDefaultName(index: number): string {
  return `Cane ${index + 1}`;
}

/** UUID v4 per un nuovo cane ospite (generato dal client, validato dal server). */
export function newGuestDogId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
