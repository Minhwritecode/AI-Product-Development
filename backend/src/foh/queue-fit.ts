import type { HostQueueEntry, QueueEntry, QueueTable, QueueTableFit } from './types.js';

export function matchQueueTables(entries: QueueEntry[], tables: QueueTable[]): HostQueueEntry[] {
  // Use the smallest fitting table so larger parties keep access to larger tables.
  const free = [...tables].sort((left, right) => left.capacity - right.capacity || left.label.localeCompare(right.label));
  const skipped: NonNullable<QueueTableFit['earlierWaiting']> = [];
  let recommended = false;

  for (const entry of entries) {
    if (entry.status !== 'CALLED') continue;
    const index = free.findIndex((table) => table.capacity >= entry.partySize);

    if (index >= 0) free.splice(index, 1);
  }

  return entries.map((entry) => {
    if (entry.status !== 'WAITING') return entry;
    const index = free.findIndex((table) => table.capacity >= entry.partySize);

    if (index < 0) {
      const status = tables.some((table) => table.capacity >= entry.partySize) ? 'WAIT_TURN' : 'NO_TABLE';
      skipped.push({ queueCode: entry.queueCode, partySize: entry.partySize });

      return { ...entry, tableFit: { status } };
    }

    const [{ label, capacity }] = free.splice(index, 1);
    const table = { label, capacity };

    if (recommended) return { ...entry, tableFit: { status: 'FITS', table } };
    recommended = true;

    return { ...entry, tableFit: { status: 'RECOMMENDED', table, earlierWaiting: [...skipped] } };
  });
}
