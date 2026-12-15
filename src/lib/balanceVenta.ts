import type { VentaConMovimientos } from './ventaConMovimientos'
import { seguimientoVenta } from './seguimientoVenta'

// Balance de una venta para saber si todo cuadra: monto, cobros, facturas y crédito. Una factura no guarda monto propio: lo que
// cubre son los pagos que se le vincularon (pagos_asociados) y, en ventas anteriores a esos vínculos, los pagos hechos antes de ella.
// Función pura, sin React ni base de datos.

const EPS = 0.01

export interface FilaPagoMetodo { metodo: string; total: number; cantidad: number }
export interface FilaFactura { numero: string; fecha: string; pagos: number; monto: number; comprobante: boolean }
export interface AlertaBalance { nivel: 'error' | 'aviso'; texto: string }

export interface BalanceVenta {
  anulada: boolean
  esCredito: boolean
  montoTotal: number
  ajustes: number
  pagosPorMetodo: FilaPagoMetodo[]
  totalPagado: number
  retenciones: number
  reembolsos: number
  saldo: number
  facturas: FilaFactura[]
  /** Pagos con factura vinculada explícitamente. */
  pagosVinculados: number
  /** Pagos hechos antes de la última factura sin vínculo explícito: la regla por fecha los da por facturados. */
  pagosPorFecha: number
  /** Pagos que ninguna factura cubre. */
  pagosSinFactura: number
  /** Cobrado con método «crédito de agencia». */
  pagadoConCredito: number
  /** Lo que queda por cobrar de una venta a crédito (cartera). */
  carteraPorCobrar: number
  /** Dinero recibido: pagos sin los cobrados con crédito de agencia. */
  pagosRecibidos: number
  /** Créditos: lo cobrado con crédito de agencia más la cartera por cobrar de una venta a crédito. */
  creditos: number
  /** Monto − pagos − créditos − retenciones + reembolsos: lo que falta (o sobra) por cobrar. */
  diferenciaCobro: number
  /** Lo que las facturas cubren de la venta: todo el monto si hay factura al día; si hay pagos posteriores a ella, el monto menos esos pagos. */
  facturado: number
  /** Monto de la venta − facturado. */
  diferenciaFactura: number
  movimientosAnulados: number
  alertas: AlertaBalance[]
  cuadra: boolean
}

export function balanceVenta(item: VentaConMovimientos): BalanceVenta {
  const activos = item.movimientos.filter((m) => !m.anulado)
  const pagos = activos.filter((m) => m.tipo === 'pago')
  const facturasMov = activos.filter((m) => (m.tipo === 'anclar' || m.tipo === 'facturar') && m.numero_factura)
  const pagoPorId = new Map(pagos.map((p) => [p.id, p]))
  const idsPagosAnulados = new Set(item.movimientos.filter((m) => m.anulado && m.tipo === 'pago').map((m) => m.id))

  // Por método de pago.
  const porMetodo = new Map<string, FilaPagoMetodo>()
  for (const p of pagos) {
    const k = p.metodo_pago || 'otros'
    const f = porMetodo.get(k) ?? { metodo: k, total: 0, cantidad: 0 }
    f.total += p.monto ?? 0
    f.cantidad += 1
    porMetodo.set(k, f)
  }

  // Facturas por número: los pagos que cubre y su monto (cada pago se cuenta una vez por factura).
  const porNumero = new Map<string, { fecha: string; ids: Set<string>; comprobante: boolean }>()
  for (const f of facturasMov) {
    const k = f.numero_factura as string
    const g = porNumero.get(k) ?? { fecha: f.fecha, ids: new Set<string>(), comprobante: false }
    for (const id of f.pagos_asociados ?? []) g.ids.add(id)
    if (f.comprobante_url) g.comprobante = true
    if (new Date(f.fecha) > new Date(g.fecha)) g.fecha = f.fecha
    porNumero.set(k, g)
  }
  const facturas: FilaFactura[] = [...porNumero.entries()].map(([numero, g]) => {
    const vivos = [...g.ids].filter((id) => pagoPorId.has(id))
    return { numero, fecha: g.fecha, pagos: vivos.length, monto: vivos.reduce((a, id) => a + (pagoPorId.get(id)?.monto ?? 0), 0), comprobante: g.comprobante }
  })

  // Cobertura de cada pago: vinculado a una factura → por fecha (hay una factura posterior) → sin factura.
  const facturasDePago = new Map<string, Set<string>>()
  for (const [numero, g] of porNumero) for (const id of g.ids) facturasDePago.set(id, (facturasDePago.get(id) ?? new Set()).add(numero))
  const ultimaFactura = facturasMov.reduce((t, f) => Math.max(t, new Date(f.fecha).getTime()), 0)
  let pagosVinculados = 0, pagosPorFecha = 0, pagosSinFactura = 0
  for (const p of pagos) {
    const monto = p.monto ?? 0
    if (facturasDePago.has(p.id)) pagosVinculados += monto
    else if (ultimaFactura && new Date(p.fecha).getTime() <= ultimaFactura) pagosPorFecha += monto
    else pagosSinFactura += monto
  }

  const facturado = facturas.length === 0 ? 0 : Math.max(0, Math.min(item.montoTotal, item.montoTotal - pagosSinFactura))
  const esCredito = item.venta.tipo === 'credito'
  const pagadoConCredito = porMetodo.get('credito_agencia')?.total ?? 0
  const carteraPorCobrar = esCredito ? Math.max(0, item.saldo) : 0

  // Diferencias: lo que hay que revisar para que la venta quede correcta.
  const alertas: AlertaBalance[] = []
  const d = (n: number) => `$${n.toFixed(2)}`
  if (!item.anulado) {
    if (item.saldo > EPS) alertas.push({ nivel: 'aviso', texto: esCredito ? `Crédito por cobrar: ${d(item.saldo)}` : `Falta cobrar ${d(item.saldo)}` })
    if (item.saldo < -EPS) alertas.push({ nivel: 'error', texto: `Cobrado de más: ${d(Math.abs(item.saldo))} sobre el monto de la venta` })
    if (item.montoTotal > EPS && facturas.length === 0) alertas.push({ nivel: 'aviso', texto: 'La venta no tiene factura' })
    if (facturas.length > 0 && pagosSinFactura > EPS) alertas.push({ nivel: 'aviso', texto: `Cobrado sin factura: ${d(pagosSinFactura)} (pagos posteriores a la última factura)` })
    for (const [id, nums] of facturasDePago) {
      if (nums.size > 1 && pagoPorId.has(id)) alertas.push({ nivel: 'error', texto: `Un pago de ${d(pagoPorId.get(id)?.monto ?? 0)} está en ${nums.size} facturas distintas (${[...nums].join(', ')})` })
    }
    for (const [numero, g] of porNumero) {
      const huerfanos = [...g.ids].filter((id) => !pagoPorId.has(id))
      if (huerfanos.length > 0) {
        const anulados = huerfanos.filter((id) => idsPagosAnulados.has(id)).length
        alertas.push({ nivel: 'aviso', texto: `La factura ${numero} está vinculada a ${huerfanos.length} ${huerfanos.length === 1 ? 'pago' : 'pagos'} ${anulados === huerfanos.length ? 'anulado' + (anulados === 1 ? '' : 's') : 'que ya no existe' + (huerfanos.length === 1 ? '' : 'n')}` })
      }
    }
    const s = seguimientoVenta(item)
    const sinComprobante = s.pagosSinEfectivo - s.pagosConComprobante
    if (sinComprobante > 0) alertas.push({ nivel: 'aviso', texto: `Falta comprobante en ${sinComprobante} ${sinComprobante === 1 ? 'pago' : 'pagos'}` })
  }

  return {
    anulada: item.anulado,
    esCredito,
    montoTotal: item.montoTotal,
    ajustes: activos.filter((m) => m.tipo === 'ajuste').length,
    pagosPorMetodo: [...porMetodo.values()].sort((a, b) => b.total - a.total),
    totalPagado: item.totalPagado,
    retenciones: item.totalRetenido,
    reembolsos: item.totalReembolsado,
    saldo: item.saldo,
    facturas,
    pagosVinculados,
    pagosPorFecha,
    pagosSinFactura,
    pagadoConCredito,
    carteraPorCobrar,
    pagosRecibidos: item.totalPagado - pagadoConCredito,
    creditos: pagadoConCredito + carteraPorCobrar,
    diferenciaCobro: item.saldo - carteraPorCobrar,
    facturado,
    diferenciaFactura: item.montoTotal - facturado,
    movimientosAnulados: item.movimientos.length - activos.length,
    alertas,
    cuadra: !item.anulado && alertas.length === 0,
  }
}
