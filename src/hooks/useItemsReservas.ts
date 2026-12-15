import { useEffect, useMemo, useState } from 'react';
import { initVerticalRxDb } from '../db/rxdb';
import { crearEstabilizador } from '../lib/estabilizarDocs';
import { useDbEpoch } from './useDbEpoch';
import type { ComandaItem } from '../db/database';

/** Productos cargados en el pedido de las reservas dadas (por id de comanda). Una sola suscripción para todas. */
export function useItemsReservas(comandaIds: string[]): ComandaItem[] {
  const dbEpoch = useDbEpoch();
  const [items, setItems] = useState<ComandaItem[]>([]);
  const ids = useMemo(() => [...new Set(comandaIds.filter(Boolean))].sort().join(','), [comandaIds]);

  useEffect(() => {
    if (!ids) return;
    let alive = true;
    let sub: { unsubscribe: () => void } | null = null;
    (async () => {
      const rxDb = await initVerticalRxDb();
      if (!alive) return;
      const estabilizar = crearEstabilizador<ComandaItem>();
      sub = rxDb.comanda_items
        .find({ selector: { comanda_id: { $in: ids.split(',') }, _deleted: { $ne: true } } })
        .$.subscribe((docs) => { if (alive) setItems(estabilizar(docs.map((d) => d.toJSON() as ComandaItem))); });
    })().catch(() => {});
    return () => { alive = false; sub?.unsubscribe(); };
  }, [ids, dbEpoch]);

  // Sin reservas con pedido no hay nada que mostrar, aunque la suscripción anterior haya dejado datos.
  return ids ? items : [];
}
