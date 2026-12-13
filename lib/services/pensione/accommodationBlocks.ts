// Blocchi pensione per tipo di alloggio: helper isomorfi (server + form cliente).
import { findAccommodation, type AccommodationCatalog } from './accommodations';

/** Un alloggio chiuso dallo staff in un periodo (estremi inclusi, YYYY-MM-DD). */
export type AccommodationBlockPeriod = {
  key: string;
  startDate: string;
  endDate: string;
};

export function formatBlockDate(value: string): string {
  // value è YYYY-MM-DD → GG/MM/AAAA
  const [year, month, day] = value.split('-');
  if (!year || !month || !day) return value;
  return `${day}/${month}/${year}`;
}

export function formatBlockPeriod(period: { startDate: string; endDate: string }): string {
  return period.startDate === period.endDate
    ? `il ${formatBlockDate(period.startDate)}`
    : `dal ${formatBlockDate(period.startDate)} al ${formatBlockDate(period.endDate)}`;
}

/** I blocchi che riguardano gli alloggi scelti. */
export function selectedAccommodationBlocks(
  blocks: AccommodationBlockPeriod[],
  selectedKeys: Iterable<string>
): AccommodationBlockPeriod[] {
  const keys = new Set(selectedKeys);
  return blocks.filter((block) => keys.has(block.key));
}

/** Messaggio per il cliente: quali alloggi scelti non sono disponibili e quando. */
export function formatBlockedAccommodationsMessage(
  blocks: AccommodationBlockPeriod[],
  catalog: AccommodationCatalog
): string | null {
  if (blocks.length === 0) return null;

  const byKey = new Map<string, AccommodationBlockPeriod[]>();
  for (const block of blocks) {
    byKey.set(block.key, [...(byKey.get(block.key) ?? []), block]);
  }

  const parts = Array.from(byKey.entries()).map(([key, periods]) => {
    const label = findAccommodation(catalog, key)?.label ?? key;
    const when = periods
      .slice()
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map(formatBlockPeriod)
      .join(' e ');
    return `${label} ${when}`;
  });

  return `Non c’è posto in ${parts.join('; ')}. Scegli un altro alloggio o un altro periodo.`;
}
