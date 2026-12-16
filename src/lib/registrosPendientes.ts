import dayjs from 'dayjs';
import type { VentaConMovimientos } from './ventaConMovimientos';
import { limpiarReferencia } from './nombreMesa';

// Lo que sigue pendiente en TODAS las ventas (no solo en un turno): cobros por cobrar, créditos, ventas sin factura y pagos sin
// comprobante, cada uno con la fecha desde la que está así, para que el usuario los revise y los resuelva.

export type TipoPendiente = 'cobrar' | 'credito' | 'sinFactura' | 'sinComprobante';

export interface RegistroPendiente {
  /** Clave estable de la fila (una venta puede salir en varias secciones, o varias veces en comprobantes). */
  clave: string;
  item: VentaConMovimientos;
  cliente: string;
  referencia: string;
  /** Lo que está pendiente: saldo por cobrar, monto de la venta sin facturar, o monto del pago sin comprobante. */
  monto: number;
  /** Desde cuándo está así (ISO). */
  desde: string;
  /** Días completos transcurridos desde `desde`. */
  dias: number;
  detalle?: string;
}

export interface ResumenPendientes {
  cobrar: RegistroPendiente[];
  credito: RegistroPendiente[];
  sinFactura: RegistroPendiente[];
  sinComprobante: RegistroPendiente[];
  /** Cantidad de ventas distintas con algo pendiente. */
  ventasAfectadas: number;
}

const EPS = 0.01;
const METODO: Record<string, string> = { tarjeta: 'Tarjeta', transferencia: 'Transferencia', credito_agencia: 'Crédito agencia', otros: 'Otro' };

export const sumaMonto = (l: RegistroPendiente[]) => l.reduce((s, r) => s + r.monto, 0);
/** La más antigua de la lista (la que lleva más días), o null si está vacía. */
export const masAntiguo = (l: RegistroPendiente[]) => l.reduce<RegistroPendiente | null>((a, r) => (!a || r.dias > a.dias ? r : a), null);

export function calcularPendientes(items: VentaConMovimientos[], hoy = dayjs()): ResumenPendientes {
  const cobrar: RegistroPendiente[] = [];
  const credito: RegistroPendiente[] = [];
  const sinFactura: RegistroPendiente[] = [];
  const sinComprobante: RegistroPendiente[] = [];
  const afectadas = new Set<string>();

  const base = (item: VentaConMovimientos, clave: string, monto: number, desde: string, detalle?: string): RegistroPendiente => ({
    clave, item, monto, desde, detalle,
    cliente: item.venta.cliente_nombre || 'Sin cliente',
    referencia: limpiarReferencia(item.venta.referencia) || '',
    dias: Math.max(0, hoy.startOf('day').diff(dayjs(desde).startOf('day'), 'day')),
  });

  for (const item of items) {
    if (item.anulado || item.montoTotal <= EPS) continue;
    // Una venta nace con su primer movimiento (el ajuste del monto): de ahí cuenta el tiempo.
    const inicio = item.movimientos[0]?.fecha ?? item.venta.created_at;

    if (item.saldo > EPS) {
      const parcial = item.totalPagado > EPS;
      const r = base(item, `${item.venta.id}:saldo`, item.saldo, inicio, parcial ? `Cobrado $${item.totalPagado.toFixed(2)} de $${item.montoTotal.toFixed(2)}` : 'Sin ningún cobro');
      (item.venta.tipo === 'credito' ? credito : cobrar).push(r);
      afectadas.add(item.venta.id);
    }

    if (!(item.facturado && item.facturaAlDia)) {
      // Desde cuándo: la primera vez que entró dinero si ya hay cobros (es cuando se puede facturar); si no, desde que se registró.
      const primerPago = item.movimientos.find(m => !m.anulado && m.tipo === 'pago' && (m.monto ?? 0) > 0)?.fecha;
      sinFactura.push(base(item, `${item.venta.id}:factura`, item.montoTotal, primerPago ?? inicio,
        item.facturado ? `Factura ${item.numeroFactura ?? ''} desactualizada: hay pagos posteriores`.replace('  ', ' ') : primerPago ? 'Cobrada sin factura' : 'Aún sin cobrar ni facturar'));
      afectadas.add(item.venta.id);
    }

    for (const m of item.movimientos) {
      if (m.anulado || m.tipo !== 'pago' || !(m.monto ?? 0) || m.metodo_pago === 'efectivo' || m.sin_comprobante || m.comprobante_url) continue;
      sinComprobante.push(base(item, `${item.venta.id}:pago:${m.id}`, m.monto ?? 0, m.fecha, METODO[m.metodo_pago ?? 'otros'] ?? 'Otro'));
      afectadas.add(item.venta.id);
    }
  }

  const antiguosPrimero = (a: RegistroPendiente, b: RegistroPendiente) => b.dias - a.dias || b.monto - a.monto;
  [cobrar, credito, sinFactura, sinComprobante].forEach(l => l.sort(antiguosPrimero));
  return { cobrar, credito, sinFactura, sinComprobante, ventasAfectadas: afectadas.size };
}

export const totalPendientes = (r: ResumenPendientes) => r.cobrar.length + r.credito.length + r.sinFactura.length + r.sinComprobante.length;
