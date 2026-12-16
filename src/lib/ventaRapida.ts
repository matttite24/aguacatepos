import { useSyncExternalStore } from 'react';

// Venta abierta en la vista rápida de Centro de Ventas (Registros pendientes). Vive aquí, y no en la página, porque su sidebar se pinta
// en el sidebar derecho global del layout, el mismo de Mesas, Reservas y Planificación.
let ventaId: string | null = null;
const oyentes = new Set<() => void>();

export function abrirVentaRapida(id: string | null) {
  ventaId = id;
  oyentes.forEach((l) => l());
}

export function useVentaRapida() {
  return useSyncExternalStore(
    (cb) => { oyentes.add(cb); return () => { oyentes.delete(cb); }; },
    () => ventaId,
  );
}
