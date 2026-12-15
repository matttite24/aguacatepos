import { fechaLocal } from '../lib/fechaLocal'
import { calcularPartes, parseReparto, esParteRepartida, type RepartoOrigen, type RepartoParte } from '../lib/reparto'
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb/plugins/core'
import { RxDBLeaderElectionPlugin } from 'rxdb/plugins/leader-election'
import { RxDBUpdatePlugin } from 'rxdb/plugins/update'
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema'
import { getRxStorageDexie } from 'rxdb/plugins/storage-dexie'
import { replicateSupabase } from 'rxdb/plugins/replication-supabase'
import { camposCambiados } from '../lib/camposCambiados'
import { supabase } from '../lib/supabase'
import { isOperativeComanda } from './comandaState'

function withSuppressedDexieWarning<T>(run: () => Promise<T>): Promise<T> {
  const originalWarn = console.warn;
  console.warn = (...args: any[]) => {
    const first = args[0];
    const message = typeof first === 'string' ? first : '';
    const isDexieRxdbWarning =
      message.includes('RxDB Open Core RxStorage') ||
      message.includes('free Dexie.js based RxStorage implementation') ||
      message.includes('rxdb-premium/plugins/shared');

    if (!isDexieRxdbWarning) {
      originalWarn(...args);
    }
  };

  return run().finally(() => {
    console.warn = originalWarn;
  });
}

addRxPlugin(RxDBUpdatePlugin)
addRxPlugin(RxDBLeaderElectionPlugin)
addRxPlugin(RxDBMigrationSchemaPlugin)

export type MesaEstado = 'libre' | 'ocupada' | 'cuenta'
export type ComandaEstado = 'pendiente' | 'en_cocina' | 'listo' | 'cuenta' | 'cerrado' | 'facturado' | 'anulada'
export type ComandaItemEstado = 'pendiente' | 'listo'

export interface RxMesa {
  id: string
  nombre: string
  estado: MesaEstado
  piso: string
  capacidad?: number
  organization_id: string
  _deleted: boolean
  _modified: string
}

export interface RxComanda {
  id: string
  folio: number
  mesa_id: string
  mesa_nombre?: string
  mesero: string
  cliente?: string
  cliente_id?: string
  estado: ComandaEstado
  habitacion_cuenta_id?: string
  nota?: string
  factura_nro?: string
  factura_nota?: string
  confirmada: boolean
  confirmada_at?: string
  cantidades_snapshot?: string | null
  total: number
  personas?: number
  created_at: string
  updated_at: string
  motivo_anulacion?: string
  anulada_por?: string | null
  anulada_at?: string | null
  organization_id: string
  _deleted: boolean
  _modified: string
  sincronizado?: boolean
  // Snapshot/override de IVA fijado para esta comanda puntual. `null`/`undefined`
  // significa que sigue el IVA global activo en vivo (comportamiento histórico).
  iva_porcentaje?: number | null
  iva_precios_con_iva?: boolean | null
  // Mesa Múltiple: una subcomanda es una comanda normal de la mesa con un
  // nombre libre informativo (persona/cabaña). Todas las subcomandas de una
  // mesa comparten mesa_id; no hay comanda "madre".
  subcomanda_nombre?: string | null
  // Subcuenta de la habitación a la que se cargó (null = cuenta principal).
  habitacion_subcuenta_id?: string | null
}

export interface RxComandaItem {
  id: string
  comanda_id: string
  item_id: string
  nombre: string
  precio: number
  cantidad: number
  modificadores?: string[]
  nota?: string
  es_bebida?: boolean | null
  estado: ComandaItemEstado
  pagado_cantidad?: number
  // Cantidad del item que se decidió no cobrar (cortesía / error de cocina /
  // descuento puntual), con motivo obligatorio para trazabilidad. Se resta
  // del total a cobrar en el checkout, pero el item sigue apareciendo en el
  // detalle de la comanda tal como se sirvió.
  cortesia_cantidad?: number | null
  cortesia_motivo?: string | null
  // Anulación puntual: el item ya fue confirmado/enviado a cocina, pero ya
  // no está disponible (se acabó, error de cocina). Nunca se borra — queda
  // visible tachado con su motivo, para trazabilidad. Mismo patrón que
  // RxPago/RxVentaMovimiento.anulado.
  anulado?: boolean
  anulado_motivo?: string | null
  anulado_at?: string | null
  anulado_por?: string | null
  /** Marca de reparto del valor entre subcomandas (JSON, ver lib/reparto.ts). */
  reparto?: string | null
  created_at?: string
  updated_at: string
  organization_id: string
  _deleted: boolean
  _modified: string
}

export interface RxPiso {
  id: string
  nombre: string
  orden: number
  organization_id: string
  _deleted: boolean
  _modified: string
}

export interface RxHabitacionCuenta {
  id: string
  mesa_id: string
  huesped: string
  cliente_id?: string
  check_in: string
  check_out?: string
  estado: 'activa' | 'cerrada'
  notas?: string
  // Subcuentas de la habitación (p. ej. 2 familias en una villa que llevan
  // consumos por separado). La cuenta "Principal" es implícita: comandas con
  // habitacion_subcuenta_id null/undefined.
  subcuentas?: Array<{ id: string; nombre: string }>
  // Nombre de la subcuenta principal (null/undefined = "Principal").
  principal_nombre?: string | null
  // Venta de reserva de hotel de la que viene esta cuenta (una venta abre una sola habitación).
  venta_id?: string
  // Reserva del módulo Hotel de la que viene esta cuenta (una cuenta por habitación reservada; las cuentas antiguas no la tienen).
  reserva_hotel_id?: string
  created_at: string
  updated_at: string
  organization_id: string
  _deleted: boolean
  _modified: string
}

export interface RxReserva {
  id: string
  nombre: string
  fecha: string
  hora: string
  personas: number
  zona_id?: string
  mesa_id?: string
  comanda_id?: string
  estado: 'pendiente' | 'confirmada' | 'cancelada' | 'completada'
  nota?: string
  abono?: number
  telefono?: string
  email?: string
  organization_id: string
  created_at: string
  updated_at: string
  _deleted: boolean
  _modified: string
}

export interface RxCategoria {
  id: string
  nombre: string
  orden?: number
  es_comida_incluida?: boolean
  // Los ítems de esta categoría (ej. Entradas) se imprimen primero en la
  // comanda de cocina, sin importar el orden en que se agregaron al pedido
  // — cocina siempre quiere ver entradas antes que fuertes de un vistazo.
  imprimir_primero?: boolean
  // Nombre del icono elegido (ver CATEGORY_ICONS en categoryIcons.ts) para
  // mostrar en las cards de categoria del selector de productos en vez de
  // solo texto. Null/undefined = sin icono asignado, se ve como antes.
  icono?: string | null
  organization_id: string
  _deleted: boolean
  _modified: string
}

async function reconciliarMesasDeHabitacion(db: any) {
  const orgId = localStorage.getItem('pos_active_org_id') || ''
  if (!orgId) return

  const [cuentasActivas, comandasAbiertas] = await Promise.all([
    db.habitacion_cuentas.find({
      selector: { organization_id: orgId, estado: 'activa', _deleted: { $ne: true } }
    }).exec(),
    db.comandas.find({
      selector: {
        organization_id: orgId,
        estado: { $nin: ['cerrado', 'facturado', 'anulada'] },
        _deleted: { $ne: true }
      }
    }).exec(),
  ])

  // Mesas de habitación con huésped: nunca se liberan aquí.
  const mesasConHuesped = new Set<string>(
    cuentasActivas.map((c: any) => String(c.mesa_id)).filter(Boolean)
  )
  // Mesas con consumo propio todavía en curso (comanda directa, o cargo a
  // habitación aún sin enviar: sincronizado === false).
  const mesasEnUso = new Set<string>()
  const mesasAReconciliar = new Set<string>()
  comandasAbiertas.forEach((comanda: any) => {
    if (!comanda?.mesa_id) return
    const mesaId = String(comanda.mesa_id)
    if (!comanda.habitacion_cuenta_id || comanda.sincronizado === false) mesasEnUso.add(mesaId)
    else mesasAReconciliar.add(mesaId) // cargo ya enviado a habitación
  })

  // Reparación de checkouts interrumpidos: cuenta activa cuyas comandas ya
  // están todas cobradas (y hay al menos una) → cerrarla y liberar la mesa.
  const comandasHab = await db.comandas.find({
    selector: { organization_id: orgId, habitacion_cuenta_id: { $ne: null }, _deleted: { $ne: true } }
  }).exec()
  for (const cuenta of cuentasActivas as any[]) {
    const propias = comandasHab.filter((c: any) => c.habitacion_cuenta_id === cuenta.id && c.estado !== 'anulada')
    if (propias.length === 0 || propias.some((c: any) => !['cerrado', 'facturado'].includes(c.estado))) continue
    const now = new Date().toISOString()
    await cuenta.update({ $set: { estado: 'cerrada', check_out: cuenta.check_out || fechaLocal(now), updated_at: now, _modified: now } } as any)
    const mesa = await db.mesas.findOne(cuenta.mesa_id).exec()
    if (mesa && mesa.toJSON().estado !== 'libre') {
      await mesa.update({ $set: { estado: 'libre', _modified: now } } as any)
    }
    mesasConHuesped.delete(String(cuenta.mesa_id))
  }

  await Promise.all([...mesasAReconciliar].map(async (mesaId) => {
    if (mesasConHuesped.has(mesaId) || mesasEnUso.has(mesaId)) return
    const mesa = await db.mesas.findOne(mesaId).exec()
    if (!mesa) return
    if (mesa.toJSON().estado !== 'libre') {
      await mesa.update({
        $set: {
          estado: 'libre',
          _modified: new Date().toISOString()
        }
      } as any)
    }
  }))
}

export interface RxMenuItem {
  id: string
  nombre: string
  precio: number
  categoria_id: string
  categoria_nombre?: string
  activo: boolean
  es_bebida?: boolean
  // Precio variable: el precio del producto es solo una referencia; al añadirlo
  // a una comanda (antes de confirmar) se puede cambiar el valor.
  precio_variable?: boolean | null
  modificadores: Array<{
    id: string
    nombre: string
    obligatorio: boolean
    multi: boolean
    opciones: string[]
  }>
  favorito?: boolean
  descripcion?: string
  imagen_url?: string
  iva_modalidad?: 'sistema' | 'especifico' | 'exento'
  iva_porcentaje?: number
  organization_id: string
  _deleted: boolean
  _modified: string
}

export type TipoCliente = 'persona_natural' | 'juridico' | 'extranjero' | 'agencia'

export interface RxCliente {
  id: string
  nombre: string
  telefono?: string
  email?: string
  direccion?: string
  dni?: string
  notas?: string
  tipo_cliente?: TipoCliente
  // Datos de facturación (pueden ser distintos al nombre del cliente)
  nombre_factura?: string
  tipo_doc?: 'cedula' | 'ruc' | 'pasaporte' | 'otro'
  numero_doc?: string
  direccion_fiscal?: string
  email_factura?: string
  created_at: string
  organization_id: string
  _deleted: boolean
  _modified: string
}

export interface RxPago {
  id: string
  comanda_id: string
  monto: number
  // Nullable: null/undefined mientras metodo_definido es false. Mesas ya no
  // elige método al cerrar — se define después, al anclar en Centro de Ventas.
  metodo_pago?: 'efectivo' | 'tarjeta' | 'transferencia' | 'otros' | null
  metodo_definido?: boolean
  fecha: string
  tipo_division?: string
  factura_nro?: string
  factura_nota?: string
  // Quién cobró (id de usuario/mesero) — capturado al momento del cobro rápido.
  usuario_id?: string
  // Detalle de comprobante: se completa después, en el anclaje desde Centro de
  // Ventas, no en el momento del cobro (para no interrumpir el servicio).
  tarjeta_red?: string
  transferencia_banco?: string
  transferencia_referencia?: string
  anclado?: boolean
  anclado_at?: string
  anclado_por?: string
  // Anulación: el cobro nunca debió contar (error, duplicado). Se excluye de
  // los totales pero NO se borra — sigue visible con su motivo.
  anulado?: boolean
  anulado_motivo?: string
  anulado_at?: string
  anulado_por?: string
  // Reembolso: el cobro fue real pero se devolvió total o parcialmente
  // después (cancelación/cambio de fecha en reservas de hotel). No anula la
  // transacción — solo resta del total efectivo. Una sola vez por cobro.
  monto_reembolsado?: number
  reembolso_motivo?: string
  reembolso_at?: string
  reembolso_por?: string
  // 3er check de estado en Centro de Ventas: conciliación con número de
  // factura del sistema contable externo. Independiente del anclaje.
  facturado?: boolean
  numero_factura?: string
  facturado_at?: string
  facturado_por?: string
  // Comprobante adjunto (foto/PDF) subido a Supabase Storage — solo se
  // guarda la URL pública, nunca el binario, en RxDB.
  comprobante_url?: string
  organization_id: string
  _deleted: boolean
  _modified: string
}

// 'pago_credito': liquidación (total o parcial) de un cobro tipo 'credito'
// existente — ver `credito_id`. Es un cobro_reserva más, con método de pago
// real (nunca 'credito_agencia'), que resta del saldo pendiente del crédito
// original sin modificarlo ni borrarlo (mismo espíritu que reembolso: se
// suma un movimiento nuevo, no se edita el histórico).
export type TipoCobroReserva = 'anticipo' | 'pago_total' | 'credito' | 'pago_credito'

// Cobro asociado a una reserva de hotel (anticipo, pago total o crédito de
// agencia). Separado de `pagos` porque las reservas no tienen comanda propia
// al momento de cobrar el anticipo. Mismo patrón de "registro rápido +
// anclaje" que RxPago.
export interface RxCobroReserva {
  id: string
  reserva_id: string
  cliente_id?: string
  monto: number
  metodo_pago: 'efectivo' | 'tarjeta' | 'transferencia' | 'credito_agencia' | 'otros'
  tipo: TipoCobroReserva
  // Solo presente cuando tipo='pago_credito': id del cobro_reserva
  // tipo='credito' que esta liquidación está pagando. Permite varias
  // liquidaciones parciales apuntando al mismo crédito.
  credito_id?: string
  tarjeta_red?: string
  transferencia_banco?: string
  transferencia_referencia?: string
  fecha: string
  usuario_id?: string
  // Metadatos opcionales de contexto (fechas de estadía y descripción libre),
  // visibles para cualquier tipo de transacción, no solo hotel.
  check_in?: string
  check_out?: string
  descripcion?: string
  anclado?: boolean
  anclado_at?: string
  anclado_por?: string
  // Ver comentario equivalente en RxPago: anular = nunca debió contar;
  // reembolsar = fue real pero se devolvió (común en cambios de fecha o
  // cancelaciones de reserva de hotel).
  anulado?: boolean
  anulado_motivo?: string
  anulado_at?: string
  anulado_por?: string
  monto_reembolsado?: number
  reembolso_motivo?: string
  reembolso_at?: string
  reembolso_por?: string
  // 3er check de estado en Centro de Ventas: conciliación con número de
  // factura del sistema contable externo. Independiente del anclaje.
  facturado?: boolean
  numero_factura?: string
  facturado_at?: string
  facturado_por?: string
  // Comprobante adjunto (foto/PDF) subido a Supabase Storage — solo se
  // guarda la URL pública, nunca el binario, en RxDB.
  comprobante_url?: string
  organization_id: string
  _deleted: boolean
  _modified: string
}

// Las 4 vías de cobro del negocio como origen fijo de una venta.
// De dónde sale la venta.
export type VentaOrigen = 'mesa' | 'reserva_restaurante' | 'reserva_hotel' | 'habitacion'
// Cómo se cobra — independiente del origen: cualquier origen puede ser
// directa (se cobra al momento) o crédito (queda pendiente, se liquida
// después contra una agencia/empresa corporativa).
export type VentaTipo = 'directa' | 'credito'

export type VentaMovimientoTipo = 'ajuste' | 'pago' | 'reembolso' | 'retencion' | 'anclar' | 'facturar' | 'anular' | 'marcar_credito' | 'comentario'

// Un evento inmutable en el historial de una venta — nunca se edita, solo
// se agregan más. 'ajuste' con monto positivo es cómo nace el monto total
// de la venta (la creación inicial es su primer ajuste). 'marcar_credito'
// registra el paso de tipo='directa' a tipo='credito' (ej. una venta
// operativa que termina facturándose a una agencia/empresa) — de una sola
// vía, no existe el movimiento inverso: si se marcó por error, se anula la
// venta y se crea una nueva en vez de revertir el historial. Embebido
// dentro de RxVenta.movimientos (no colección propia): RxDB community
// limita a 13 colecciones locales simultáneas, así que el historial vive
// como array dentro del mismo documento en vez de una tabla de detalle
// separada.
export interface RxVentaMovimiento {
  id: string
  tipo: VentaMovimientoTipo
  // Presente en ajuste/pago/reembolso; ausente en anclar/facturar/anular.
  monto?: number
  metodo_pago?: 'efectivo' | 'tarjeta' | 'transferencia' | 'credito_agencia' | 'otros'
  tarjeta_red?: string
  transferencia_banco?: string
  transferencia_referencia?: string
  motivo?: string
  numero_factura?: string
  pagos_asociados?: string[]
  comprobante_url?: string
  fecha: string
  usuario_id?: string
  // Única excepción al "nunca se edita, solo se agrega": anular un
  // movimiento puntual (se cargó mal un dato) reescribe ESTE campo sobre el
  // movimiento existente — el registro nunca se borra ni se toca en nada
  // más (monto, motivo, fecha quedan intactos como evidencia), solo se
  // excluye de los cálculos derivados (ver useVentasConMovimientos).
  anulado?: boolean
  anulado_motivo?: string
  anulado_at?: string
  anulado_por?: string
  // Cierre de turno que incluyó este cobro (pago o reembolso). Un movimiento con cierre_id ya no entra al cierre siguiente.
  cierre_id?: string
  // Pago de tarjeta cobrado en caja: el voucher lo imprime el terminal, así que no lleva comprobante adjunto. Un pago
  // marcado así cuenta como respaldado en el seguimiento de la venta y en el cierre de caja.
  sin_comprobante?: boolean
}

// Venta: unidad de negocio (Centro de Ventas v2). Reemplaza el enfoque de
// RxPago/RxCobroReserva como "pago único inmutable" — la venta es identidad
// + origen + un array de movimientos embebidos. Su monto total, saldo y
// estado (anclado/facturado/anulado) se derivan sumando/inspeccionando
// `movimientos`, nunca son campos propios. Así una venta puede aumentar
// (ajuste), pagarse en partes (pago), reembolsarse (reembolso) o cambiar de
// estado — todo trazable con fecha, en vez de flags sueltos sobre un monto
// fijo. RxDB no soporta bien mutar sub-arrays vía update parcial con
// conflictos concurrentes, pero el volumen de movimientos por venta es bajo
// (decenas, no miles) así que reescribir el array completo en cada
// `agregarVentaMovimiento` es aceptable.
export interface RxVenta {
  id: string
  origen: VentaOrigen
  tipo: VentaTipo
  cliente_id?: string
  // Nombre libre cuando no hay cliente_id (comanda.cliente texto libre,
  // huésped de hotel escrito a mano, etc.)
  cliente_nombre?: string
  // Descripción visible en la lista: "Mesa 3 · #45", "Reserva de hotel — Juan Pérez"...
  referencia?: string
  // Vínculo opcional al origen real cuando existe (comanda_id de Mesas).
  comanda_id?: string
  // Reserva de hotel: fechas de llegada y salida (YYYY-MM-DD). La llegada alimenta las tarjetas de «Llegadas» de Mesas › Hotel.
  llegada?: string
  salida?: string
  // Documento de la venta en sí (factura, confirmación de reserva, etc.) —
  // distinto del comprobante de cada movimiento (RxVentaMovimiento.comprobante_url,
  // que es el respaldo de un pago/ajuste/reembolso puntual).
  documento_url?: string
  documento_nombre?: string
  movimientos: RxVentaMovimiento[]
  created_at: string
  usuario_id?: string
  organization_id: string
  _deleted: boolean
  _modified: string
}

export interface RxAjusteIva {
  id: string
  porcentaje: number
  activo: boolean
  precios_con_iva?: boolean
  /** Vigencia opcional (YYYY-MM-DD) para tasas temporales, p. ej. 8% en feriados. Solo genera avisos. */
  vigente_desde?: string | null
  vigente_hasta?: string | null
  organization_id: string
  _deleted: boolean
  _modified: string
}

// Membresía de usuario en una organización. Las credenciales viven SOLO en Supabase Auth
// (user_id = auth.users.id; una misma cuenta puede tener membresías en varias organizaciones).
// Esta tabla es de solo lectura en el cliente y se muta vía la Edge Function manage-users.
export interface RxUsuario {
  id: string
  user_id: string
  nombre: string
  rol: 'admin' | 'mesero' | 'cajero'
  email?: string
  organization_id: string
  activo: boolean
  _deleted: boolean
  _modified: string
}

const mesaSchema = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    nombre: { type: 'string' },
    estado: { type: 'string', enum: ['libre', 'ocupada', 'cuenta'] },
    piso: { type: 'string' },
    capacidad: { type: 'number' },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'nombre', 'estado', 'piso', 'organization_id', '_deleted', '_modified'],
  indexes: ['estado', 'piso', 'organization_id', '_modified']
} as const

const comandaSchema = {
  version: 7,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    folio: { type: 'number' },
    mesa_id: { type: 'string' },
    mesa_nombre: { type: ['string', 'null'] },
    mesero: { type: 'string' },
    cliente: { type: ['string', 'null'] },
    cliente_id: { type: ['string', 'null'] },
    estado: { type: 'string', enum: ['pendiente', 'en_cocina', 'listo', 'cuenta', 'cerrado', 'facturado', 'anulada'] },
    habitacion_cuenta_id: { type: ['string', 'null'] },
    nota: { type: ['string', 'null'] },
    factura_nro: { type: ['string', 'null'] },
    factura_nota: { type: ['string', 'null'] },
    confirmada: { type: 'boolean' },
    confirmada_at: { type: ['string', 'null'] },
    cantidades_snapshot: { type: ['string', 'null'] }, // JSON: { [item_id]: cantidad } al momento de confirmar
    sincronizado: { type: ['boolean', 'null'] },
    total: { type: 'number' },
    personas: { type: ['number', 'null'] },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
    motivo_anulacion: { type: ['string', 'null'] },
    anulada_por: { type: ['string', 'null'] },
    anulada_at: { type: ['string', 'null'] },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' },
    // Snapshot de IVA tomado al crear la comanda, editable luego a mano desde
    // el detalle de la comanda. `null` = sigue el IVA global activo en vivo.
    iva_porcentaje: { type: ['number', 'null'] },
    iva_precios_con_iva: { type: ['boolean', 'null'] },
    subcomanda_nombre: { type: ['string', 'null'] },
    habitacion_subcuenta_id: { type: ['string', 'null'] }
  },
  required: ['id', 'folio', 'mesa_id', 'mesero', 'estado', 'confirmada', 'total', 'created_at', 'updated_at', 'organization_id', '_deleted', '_modified'],
  indexes: ['folio', 'mesa_id', 'estado', 'organization_id', 'updated_at', '_modified']
} as const

const comandaItemSchema = {
  version: 3,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    comanda_id: { type: 'string' },
    item_id: { type: 'string' },
    nombre: { type: 'string' },
    precio: { type: 'number' },
    cantidad: { type: 'number' },
    modificadores: { type: 'array', items: { type: 'string' } },
    nota: { type: ['string', 'null'] },
    estado: { type: 'string', enum: ['pendiente', 'listo'] },
    pagado_cantidad: { type: ['number', 'null'] },
    cortesia_cantidad: { type: ['number', 'null'] },
    cortesia_motivo: { type: ['string', 'null'] },
    anulado: { type: 'boolean' },
    anulado_motivo: { type: ['string', 'null'] },
    anulado_at: { type: ['string', 'null'] },
    anulado_por: { type: ['string', 'null'] },
    reparto: { type: ['string', 'null'] },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'comanda_id', 'item_id', 'nombre', 'precio', 'cantidad', 'estado', 'updated_at', 'organization_id', '_deleted', '_modified'],
  indexes: ['comanda_id', 'item_id', 'estado', 'organization_id', 'updated_at', '_modified']
} as const

const pisoSchema = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    nombre: { type: 'string' },
    orden: { type: 'number' },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'nombre', 'orden', 'organization_id', '_deleted', '_modified'],
  indexes: ['nombre', 'orden', 'organization_id', '_modified']
} as const

const habitacionCuentaSchema = {
  version: 4,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    mesa_id: { type: 'string' },
    huesped: { type: 'string' },
    cliente_id: { type: 'string' },
    check_in: { type: 'string' },
    check_out: { type: 'string' },
    estado: { type: 'string', enum: ['activa', 'cerrada'] },
    notas: { type: 'string' },
    subcuentas: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, nombre: { type: 'string' } },
        required: ['id', 'nombre']
      }
    },
    principal_nombre: { type: ['string', 'null'] },
    venta_id: { type: ['string', 'null'] },
    reserva_hotel_id: { type: ['string', 'null'] },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'mesa_id', 'huesped', 'check_in', 'estado', 'created_at', 'updated_at', 'organization_id', '_deleted', '_modified'],
  indexes: ['mesa_id', 'estado', 'organization_id', 'updated_at', '_modified']
} as const

const reservaSchema = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    nombre: { type: 'string' },
    fecha: { type: 'string' },
    hora: { type: 'string' },
    personas: { type: ['number', 'null'] },
    zona_id: { type: ['string', 'null'] },
    mesa_id: { type: ['string', 'null'] },
    comanda_id: { type: ['string', 'null'] },
    estado: { type: 'string', enum: ['pendiente', 'confirmada', 'cancelada', 'completada'] },
    nota: { type: ['string', 'null'] },
    abono: { type: ['number', 'null'] },
    telefono: { type: ['string', 'null'] },
    email: { type: ['string', 'null'] },
    organization_id: { type: 'string' },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'nombre', 'fecha', 'hora', 'personas', 'estado', 'organization_id', 'created_at', 'updated_at', '_deleted', '_modified'],
  indexes: ['fecha', 'estado', 'organization_id', '_modified']
} as const

const categoriaSchema = {
  version: 2,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    nombre: { type: 'string' },
    orden: { type: 'number' },
    es_comida_incluida: { type: 'boolean' },
    imprimir_primero: { type: 'boolean' },
    icono: { type: ['string', 'null'] },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'nombre', 'organization_id', '_deleted', '_modified'],
  indexes: ['nombre', 'organization_id', '_modified']
} as const

const menuItemSchema = {
  version: 2,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    nombre: { type: 'string' },
    precio: { type: 'number' },
    categoria_id: { type: 'string' },
    categoria_nombre: { type: 'string' },
    activo: { type: 'boolean' },
    es_bebida: { type: ['boolean', 'null'] },
    precio_variable: { type: ['boolean', 'null'] },
    modificadores: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          nombre: { type: 'string' },
          obligatorio: { type: 'boolean' },
          multi: { type: 'boolean' },
          opciones: { type: 'array', items: { type: 'string' } }
        },
        required: ['id', 'nombre', 'obligatorio', 'multi', 'opciones']
      }
    },
    favorito: { type: ['boolean', 'null'] },
    descripcion: { type: ['string', 'null'] },
    imagen_url: { type: ['string', 'null'] },
    iva_modalidad: { type: ['string', 'null'], enum: ['sistema', 'especifico', 'exento'] },
    iva_porcentaje: { type: ['number', 'null'] },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'nombre', 'precio', 'categoria_id', 'activo', 'modificadores', 'organization_id', '_deleted', '_modified'],
  indexes: ['categoria_id', 'activo', 'organization_id', '_modified']
} as const

const clienteSchema = {
  version: 1,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    nombre: { type: 'string' },
    telefono: { type: ['string', 'null'] },
    email: { type: ['string', 'null'] },
    direccion: { type: ['string', 'null'] },
    dni: { type: ['string', 'null'] },
    notas: { type: ['string', 'null'] },
    tipo_cliente: { type: ['string', 'null'], enum: ['persona_natural', 'juridico', 'extranjero', 'agencia', null] },
    nombre_factura: { type: ['string', 'null'] },
    tipo_doc: { type: ['string', 'null'] },
    numero_doc: { type: ['string', 'null'] },
    direccion_fiscal: { type: ['string', 'null'] },
    email_factura: { type: ['string', 'null'] },
    created_at: { type: 'string' },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'nombre', 'created_at', 'organization_id', '_deleted', '_modified'],
  indexes: ['nombre', 'organization_id', '_modified'],
} as const

const pagoSchema = {
  version: 6,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    comanda_id: { type: 'string' },
    monto: { type: 'number' },
    // Nullable: al cerrar la mesa en Mesas ya no se elige método — llega
    // "pendiente de definir" y se completa al anclar en Centro de Ventas.
    // No es un método más del enum, es la ausencia de definición.
    metodo_pago: { type: ['string', 'null'], enum: ['efectivo', 'tarjeta', 'transferencia', 'otros', null] },
    // No-nullable (indexable): true una vez que se eligió el método real.
    metodo_definido: { type: 'boolean' },
    fecha: { type: 'string' },
    tipo_division: { type: 'string' },
    factura_nro: { type: 'string' },
    factura_nota: { type: 'string' },
    usuario_id: { type: ['string', 'null'] },
    tarjeta_red: { type: ['string', 'null'] },
    transferencia_banco: { type: ['string', 'null'] },
    transferencia_referencia: { type: ['string', 'null'] },
    // No-nullable: RxDB no permite indexar campos con tipo ['boolean','null'].
    // Default false vía migrationStrategy para los pagos existentes.
    anclado: { type: 'boolean' },
    anclado_at: { type: ['string', 'null'] },
    anclado_por: { type: ['string', 'null'] },
    anulado: { type: 'boolean' },
    anulado_motivo: { type: ['string', 'null'] },
    anulado_at: { type: ['string', 'null'] },
    anulado_por: { type: ['string', 'null'] },
    monto_reembolsado: { type: 'number' },
    reembolso_motivo: { type: ['string', 'null'] },
    reembolso_at: { type: ['string', 'null'] },
    reembolso_por: { type: ['string', 'null'] },
    // 3er check de estado en Centro de Ventas: número de factura con el que
    // se concilió esta transacción contra el sistema contable externo.
    // No-nullable (indexable): true una vez que se registró la factura.
    facturado: { type: 'boolean' },
    numero_factura: { type: ['string', 'null'] },
    facturado_at: { type: ['string', 'null'] },
    facturado_por: { type: ['string', 'null'] },
    // Comprobante adjunto (foto/PDF), subido a Supabase Storage — solo se
    // guarda la URL pública. No se indexa: opcional y no se filtra por él.
    comprobante_url: { type: ['string', 'null'] },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'comanda_id', 'monto', 'fecha', 'metodo_definido', 'anclado', 'anulado', 'monto_reembolsado', 'facturado', 'organization_id', '_deleted', '_modified'],
  // metodo_pago no se indexa: es nullable ahora (RxDB no permite indexar
  // campos nullable). Se filtra por metodo_definido en su lugar.
  indexes: ['comanda_id', 'fecha', 'organization_id', '_modified', 'metodo_definido', 'anclado', 'anulado', 'facturado']
} as const

export const cobroReservaSchema = {
  version: 6,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    reserva_id: { type: 'string' },
    cliente_id: { type: ['string', 'null'] },
    monto: { type: 'number' },
    metodo_pago: { type: 'string', enum: ['efectivo', 'tarjeta', 'transferencia', 'credito_agencia', 'otros'] },
    tipo: { type: 'string', enum: ['anticipo', 'pago_total', 'credito', 'pago_credito'] },
    // Solo en tipo='pago_credito': id del cobro_reserva tipo='credito' que
    // se está liquidando (total o parcialmente).
    credito_id: { type: ['string', 'null'] },
    tarjeta_red: { type: ['string', 'null'] },
    transferencia_banco: { type: ['string', 'null'] },
    transferencia_referencia: { type: ['string', 'null'] },
    fecha: { type: 'string' },
    usuario_id: { type: ['string', 'null'] },
    check_in: { type: ['string', 'null'] },
    check_out: { type: ['string', 'null'] },
    descripcion: { type: ['string', 'null'] },
    // No-nullable: mismo motivo que en pagoSchema (RxDB no indexa campos nullable).
    anclado: { type: 'boolean' },
    anclado_at: { type: ['string', 'null'] },
    anclado_por: { type: ['string', 'null'] },
    anulado: { type: 'boolean' },
    anulado_motivo: { type: ['string', 'null'] },
    anulado_at: { type: ['string', 'null'] },
    anulado_por: { type: ['string', 'null'] },
    monto_reembolsado: { type: 'number' },
    reembolso_motivo: { type: ['string', 'null'] },
    reembolso_at: { type: ['string', 'null'] },
    reembolso_por: { type: ['string', 'null'] },
    // 3er check de estado en Centro de Ventas: número de factura con el que
    // se concilió esta transacción contra el sistema contable externo.
    facturado: { type: 'boolean' },
    numero_factura: { type: ['string', 'null'] },
    facturado_at: { type: ['string', 'null'] },
    facturado_por: { type: ['string', 'null'] },
    // Comprobante adjunto (foto/PDF), subido a Supabase Storage — solo se
    // guarda la URL pública. No se indexa: opcional y no se filtra por él.
    comprobante_url: { type: ['string', 'null'] },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'reserva_id', 'monto', 'metodo_pago', 'tipo', 'fecha', 'anclado', 'anulado', 'monto_reembolsado', 'facturado', 'organization_id', '_deleted', '_modified'],
  // cliente_id no se indexa: es opcional (['string','null']) y RxDB no permite
  // indexar campos nullable. El filtro por cliente se hace en memoria sobre
  // la suscripción completa (ver useRxCobrosReserva + CobrosTab).
  indexes: ['reserva_id', 'fecha', 'organization_id', '_modified', 'anclado', 'facturado']
} as const

// Sub-esquema embebido — un movimiento dentro de RxVenta.movimientos.
// No es colección propia (ver comentario en RxVentaMovimiento).
const ventaMovimientoSubSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    tipo: { type: 'string', enum: ['ajuste', 'pago', 'reembolso', 'retencion', 'anclar', 'facturar', 'anular', 'marcar_credito', 'comentario'] },
    monto: { type: ['number', 'null'] },
    metodo_pago: { type: ['string', 'null'], enum: ['efectivo', 'tarjeta', 'transferencia', 'credito_agencia', 'otros', null] },
    tarjeta_red: { type: ['string', 'null'] },
    transferencia_banco: { type: ['string', 'null'] },
    transferencia_referencia: { type: ['string', 'null'] },
    motivo: { type: ['string', 'null'] },
    numero_factura: { type: ['string', 'null'] },
    comprobante_url: { type: ['string', 'null'] },
    fecha: { type: 'string' },
    usuario_id: { type: ['string', 'null'] },
    anulado: { type: ['boolean', 'null'] },
    anulado_motivo: { type: ['string', 'null'] },
    anulado_at: { type: ['string', 'null'] },
    anulado_por: { type: ['string', 'null'] },
    cierre_id: { type: ['string', 'null'] },
    sin_comprobante: { type: ['boolean', 'null'] }
  },
  required: ['id', 'tipo', 'fecha']
} as const

const ventaSchema = {
  version: 9,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    // De dónde sale la venta.
    origen: { type: 'string', enum: ['mesa', 'reserva_restaurante', 'reserva_hotel', 'habitacion'] },
    // Cómo se cobra — independiente del origen (ver comentario en RxVenta).
    tipo: { type: 'string', enum: ['directa', 'credito'] },
    cliente_id: { type: ['string', 'null'] },
    cliente_nombre: { type: ['string', 'null'] },
    referencia: { type: ['string', 'null'] },
    comanda_id: { type: ['string', 'null'] },
    llegada: { type: ['string', 'null'] },
    salida: { type: ['string', 'null'] },
    // Documento de la venta (factura, confirmación de reserva) — distinto
    // del comprobante por movimiento (ver ventaMovimientoSubSchema).
    documento_url: { type: ['string', 'null'] },
    documento_nombre: { type: ['string', 'null'] },
    movimientos: { type: 'array', items: ventaMovimientoSubSchema },
    created_at: { type: 'string' },
    usuario_id: { type: ['string', 'null'] },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'origen', 'tipo', 'movimientos', 'created_at', 'organization_id', '_deleted', '_modified'],
  // cliente_id y comanda_id no se indexan: son opcionales (['string','null'])
  // y RxDB no permite indexar campos nullable. El filtro por cliente/comanda
  // se hace en memoria sobre la suscripción completa (ver useVentasConMovimientos).
  indexes: ['organization_id', '_modified', 'origen', 'tipo']
} as const

const ajusteIvaSchema = {
  version: 1,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    porcentaje: { type: 'number' },
    activo: { type: 'boolean' },
    precios_con_iva: { type: 'boolean' },
    vigente_desde: { type: ['string', 'null'] },
    vigente_hasta: { type: ['string', 'null'] },
    organization_id: { type: 'string' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'porcentaje', 'activo', 'organization_id', '_deleted', '_modified'],
  indexes: ['activo', 'organization_id', '_modified']
} as const

const usuarioSchema = {
  version: 3,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    user_id: { type: 'string', maxLength: 100 },
    nombre: { type: 'string' },
    rol: { type: 'string', enum: ['admin', 'mesero', 'cajero'] },
    email: { type: 'string' },
    organization_id: { type: 'string' },
    activo: { type: 'boolean' },
    _deleted: { type: 'boolean' },
    _modified: { type: 'string' }
  },
  required: ['id', 'user_id', 'nombre', 'rol', 'organization_id', 'activo', '_deleted', '_modified'],
  indexes: ['rol', 'activo', 'organization_id', '_modified', 'user_id']
} as const

export type VerticalCollections = {
  clientes: RxCollection<RxCliente>
  categorias: RxCollection<RxCategoria>
  mesas: RxCollection<RxMesa>
  comandas: RxCollection<RxComanda>
  comanda_items: RxCollection<RxComandaItem>
  pisos: RxCollection<RxPiso>
  habitacion_cuentas: RxCollection<RxHabitacionCuenta>
  reservas: RxCollection<RxReserva>
  pagos: RxCollection<RxPago>
  ventas: RxCollection<RxVenta>
  ajustes_iva: RxCollection<RxAjusteIva>
  usuarios: RxCollection<RxUsuario>
  menu_items: RxCollection<RxMenuItem>
}

let verticalDbPromise: Promise<RxDatabase<VerticalCollections>> | null = null
let verticalReplicationState: ReturnType<typeof startVerticalReplication> | null = null
let verticalReplicationOrgId: string | null = null
// Lock de inicialización: si initVerticalRxDb() se llama dos veces casi al
// mismo tiempo (ej. un handler que la llama directo + un useEffect reactivo
// al mismo cambio de organización), sin este lock ambas pasan el chequeo
// `!verticalReplicationState` antes de que la primera termine de asignarlo,
// arrancando la replicación por duplicado y dejándola en un estado roto.
let initInFlight: Promise<RxDatabase<VerticalCollections>> | null = null
// Lock contra resetLocalDatabase() corriendo en paralelo a una
// inicialización: sin esto, initVerticalRxDbInner() puede leer
// verticalDbPromise justo antes de que el reset la destruya, y terminar
// devolviendo/operando sobre una instancia ya destruida (RxDB DB9).
let resetInFlight: Promise<void> | null = null
// Se resuelve cuando el primer pull de todas las colecciones de la
// replicación activa completó (ver startVerticalReplication). La UI puede
// esperar esta promesa tras vincular un dispositivo para no exponer una
// pantalla vacía mientras el pull inicial sigue en curso.
let initialSyncPromise: Promise<void> | null = null
let suspendHooks = false

/**
 * Epoch de la base de datos local. Sube cada vez que se recrea la DB
 * (desvincular → vincular). Los hooks de React deben incluirlo en su
 * array de dependencias para re-suscribirse a la nueva instancia de
 * colección en vez de quedar pegados a la instancia destruida.
 */
let _dbEpoch = 0
const _dbEpochListeners = new Set<() => void>()

export function getDbEpoch() { return _dbEpoch }

export function subscribeDbEpoch(fn: () => void): () => void {
  _dbEpochListeners.add(fn)
  return () => _dbEpochListeners.delete(fn)
}

function bumpDbEpoch() {
  _dbEpoch++
  _dbEpochListeners.forEach(fn => fn())
}


function getActiveOrgIdStrict() {
  const orgId = localStorage.getItem('pos_active_org_id') || ''
  if (!orgId) {
    throw new Error('No hay una organización activa.')
  }
  return orgId
}

export function setSuspendHooks(val: boolean) {
  suspendHooks = val
}

// Bump de nombre para cortar compatibilidad con el esquema anterior y arrancar limpio.
export async function createVerticalRxDb(name = 'pos_food_vertical_8') {
  const db = await withSuppressedDexieWarning(() => createRxDatabase({
    name,
    storage: getRxStorageDexie(),
    multiInstance: true
  }))

  const collectionsConfig: Record<string, any> = {
    clientes: {
      schema: clienteSchema,
      migrationStrategies: {
        1: (oldDoc: any) => ({
          ...oldDoc,
          tipo_cliente: oldDoc.tipo_cliente ?? 'persona_natural',
          nombre_factura: oldDoc.nombre_factura ?? null,
          tipo_doc: oldDoc.tipo_doc ?? null,
          numero_doc: oldDoc.numero_doc ?? null,
          direccion_fiscal: oldDoc.direccion_fiscal ?? null,
          email_factura: oldDoc.email_factura ?? null,
        }),
      },
    },
    categorias: {
 schema: categoriaSchema,
 migrationStrategies: {
 // v0 → v1: agrega imprimir_primero — categorías (ej. Entradas) cuyos
 // ítems van siempre al inicio de la comanda de cocina.
 1: (oldDoc: any) => ({ ...oldDoc, imprimir_primero: false }),
 // v1 → v2: agrega icono — el admin lo elige manualmente por categoría
 // para mostrarlo en las cards del selector de productos.
 2: (oldDoc: any) => ({ ...oldDoc, icono: null }),
 },
 },
    mesas: { schema: mesaSchema },
    comandas: {
      schema: comandaSchema,
      migrationStrategies: {
        // v0 → v1: agrega confirmada_at (nullable) a todas las comandas existentes
        1: (oldDoc: any) => ({ ...oldDoc, confirmada_at: null }),
        // v1 → v2: agrega cantidades_snapshot (nullable)
        2: (oldDoc: any) => ({ ...oldDoc, cantidades_snapshot: null }),
        // v2 → v3: agrega sincronizado para comandas vinculadas a habitación
        3: (oldDoc: any) => ({ ...oldDoc, sincronizado: oldDoc.habitacion_cuenta_id ? false : null }),
        // v3 → v4: agrega override de IVA por comanda (snapshot al crear / edición manual).
        // Comandas existentes quedan en null = siguen el IVA global activo, sin cambio de comportamiento.
        4: (oldDoc: any) => ({ ...oldDoc, iva_porcentaje: null, iva_precios_con_iva: null }),
        // v4 → v5: Mesa Múltiple — nombre de subcomanda (null = comanda normal).
        5: (oldDoc: any) => ({ ...oldDoc, subcomanda_nombre: null }),
        // v5 → v6: subcuenta de habitación (null = cuenta principal).
        6: (oldDoc: any) => ({ ...oldDoc, habitacion_subcuenta_id: null }),
        // v6 → v7: auditoría de anulación (quién y cuándo).
        7: (oldDoc: any) => ({ ...oldDoc, anulada_por: null, anulada_at: null })
      }
    },
    comanda_items: {
      schema: comandaItemSchema,
      migrationStrategies: {
        // v0 → v1: agrega cortesía por item (cantidad no cobrada + motivo)
        1: (oldDoc: any) => ({ ...oldDoc, cortesia_cantidad: 0, cortesia_motivo: null }),
        // v1 → v2: agrega anulado/anulado_motivo/anulado_at/anulado_por —
        // anular un ítem puntual ya enviado a cocina sin borrarlo.
        2: (oldDoc: any) => ({
          ...oldDoc,
          anulado: oldDoc.anulado ?? false,
          anulado_motivo: oldDoc.anulado_motivo ?? null,
          anulado_at: oldDoc.anulado_at ?? null,
          anulado_por: oldDoc.anulado_por ?? null,
        }),
        // v2 → v3: marca de reparto del valor entre subcomandas — passthrough.
        3: (oldDoc: any) => ({ ...oldDoc, reparto: oldDoc.reparto ?? null }),
      }
    },
    pisos: { schema: pisoSchema },
    habitacion_cuentas: {
      schema: habitacionCuentaSchema,
      migrationStrategies: {
        // v0 → v1: subcuentas de habitación (vacío = solo cuenta principal).
        1: (oldDoc: any) => ({ ...oldDoc, subcuentas: [] }),
        // v1 → v2: nombre editable de la subcuenta principal.
        2: (oldDoc: any) => ({ ...oldDoc, principal_nombre: null }),
        // v2 → v3: venta_id opcional (cuenta abierta desde una reserva de hotel) — passthrough.
        3: (oldDoc: any) => oldDoc,
        // v3 → v4: reserva_hotel_id opcional (la reserva del módulo Hotel de la que viene la cuenta) — passthrough.
        4: (oldDoc: any) => oldDoc
      }
    },
    reservas: { schema: reservaSchema },
    pagos: {
      schema: pagoSchema,
      migrationStrategies: {
        // v0 → v1: agrega campos de detalle de comprobante + trazabilidad de anclaje.
        // Nulos por defecto: el registro rápido existente no los llenaba.
        1: (oldDoc: any) => ({
          ...oldDoc,
          usuario_id: oldDoc.usuario_id ?? null,
          tarjeta_red: oldDoc.tarjeta_red ?? null,
          transferencia_banco: oldDoc.transferencia_banco ?? null,
          transferencia_referencia: oldDoc.transferencia_referencia ?? null,
          anclado: oldDoc.anclado ?? false,
          anclado_at: oldDoc.anclado_at ?? null,
          anclado_por: oldDoc.anclado_por ?? null,
        }),
        // v1 → v2: agrega anulación y reembolso.
        2: (oldDoc: any) => ({
          ...oldDoc,
          anulado: oldDoc.anulado ?? false,
          anulado_motivo: oldDoc.anulado_motivo ?? null,
          anulado_at: oldDoc.anulado_at ?? null,
          anulado_por: oldDoc.anulado_por ?? null,
          monto_reembolsado: oldDoc.monto_reembolsado ?? 0,
          reembolso_motivo: oldDoc.reembolso_motivo ?? null,
          reembolso_at: oldDoc.reembolso_at ?? null,
          reembolso_por: oldDoc.reembolso_por ?? null,
        }),
        // v2 → v3: pagos existentes ya tenían método elegido en el momento
        // del cobro (flujo previo), así que quedan con metodo_definido=true
        // y su metodo_pago tal cual. Solo los pagos nuevos (creados desde el
        // checkout ya simplificado) nacen con metodo_definido=false.
        3: (oldDoc: any) => ({
          ...oldDoc,
          metodo_definido: oldDoc.metodo_definido ?? (oldDoc.metodo_pago != null),
        }),
        // v3 → v4: bump sin cambio de datos. Fuerza reconstrucción del
        // schema en cachés locales que quedaron con una v3 previa a la
        // definición final (mismo caso que usuarios v2→v3 más abajo).
        4: (oldDoc: any) => oldDoc,
        // v4 → v5: 3er check de estado — conciliación con número de factura.
        5: (oldDoc: any) => ({
          ...oldDoc,
          facturado: oldDoc.facturado ?? false,
          numero_factura: oldDoc.numero_factura ?? (oldDoc.factura_nro || null),
          facturado_at: oldDoc.facturado_at ?? null,
          facturado_por: oldDoc.facturado_por ?? null,
        }),
        // v5 → v6: adjunto de comprobante (Centro de Ventas).
        6: (oldDoc: any) => ({
          ...oldDoc,
          comprobante_url: oldDoc.comprobante_url ?? null,
        }),
      },
    },
    // cobros_reserva: retirada del registro activo de colecciones — RxDB
    // community limita a 13 colecciones locales simultáneas y ya no recibe
    // nuevos registros (reemplazada por `ventas`). Su tabla y datos en
    // Supabase NO se tocan ni se borran, solo dejamos de abrirla localmente.
    ventas: {
      schema: ventaSchema,
      migrationStrategies: {
        // v0 → v1: agrega 'marcar_credito' al enum de movimientos[].tipo —
        // passthrough, ningún documento existente usa ese valor todavía.
        1: (oldDoc: any) => oldDoc,
        // v1 → v2: documento de venta (factura/confirmación) — separado del
        // comprobante por movimiento, que ya vivía en cada RxVentaMovimiento.
        2: (oldDoc: any) => ({
          ...oldDoc,
          documento_url: oldDoc.documento_url ?? null,
          documento_nombre: oldDoc.documento_nombre ?? null,
        }),
        // v2 → v3: agrega 'comentario' al enum de movimientos[].tipo —
        // passthrough, ningún documento existente usa ese valor todavía.
        3: (oldDoc: any) => oldDoc,
        // v3 → v4: agrega anulado/anulado_motivo/anulado_at/anulado_por a
        // cada movimiento — permite anular un movimiento puntual (se cargó
        // mal) sin borrarlo, en vez de solo poder anular la venta entera.
        4: (oldDoc: any) => ({
          ...oldDoc,
          movimientos: (oldDoc.movimientos ?? []).map((m: any) => ({
            ...m,
            anulado: m.anulado ?? false,
            anulado_motivo: m.anulado_motivo ?? null,
            anulado_at: m.anulado_at ?? null,
            anulado_por: m.anulado_por ?? null,
          })),
        }),
        // v4 → v5: agrega 'habitacion' al enum de origen — passthrough,
        // ningún documento existente usa ese valor todavía.
        5: (oldDoc: any) => oldDoc,
        // v5 → v6: cierre_id opcional en cada movimiento (cierre de turno) — passthrough,
        // ningún movimiento existente pertenece a un cierre todavía.
        6: (oldDoc: any) => oldDoc,
        // v6 → v7: sin_comprobante opcional en cada movimiento (pago de tarjeta cobrado en caja) — passthrough,
        // ningún movimiento existente lo usa todavía.
        7: (oldDoc: any) => oldDoc,
        // v7 → v8: agrega 'retencion' al enum de movimientos[].tipo (retención o comisión bancaria que el
        // cliente descuenta al pagar) — passthrough, ningún movimiento existente usa ese valor todavía.
        8: (oldDoc: any) => oldDoc,
        // v8 → v9: llegada y salida opcionales (reserva de hotel) — passthrough, ninguna venta existente las tiene.
        9: (oldDoc: any) => oldDoc,
      },
    },
    ajustes_iva: {
      schema: ajusteIvaSchema,
      migrationStrategies: {
        // v0 → v1: agrega vigencia opcional (vigente_desde/hasta) — passthrough.
        1: (oldDoc: any) => oldDoc,
      },
    },
    usuarios: {
      schema: usuarioSchema,
      migrationStrategies: {
        // v0 → v1: elimina la contraseña en texto plano (credenciales migradas a Supabase Auth)
        1: (oldDoc: any) => { const { password: _password, ...rest } = oldDoc; return rest },
        // v1 → v2: membresías multi-organización (las filas antiguas usaban id = auth uid)
        2: (oldDoc: any) => ({ ...oldDoc, user_id: oldDoc.user_id ?? oldDoc.id }),
        // v2 → v3: sin cambios de datos; solo fuerza reconstrucción del esquema en cachés
        // locales que quedaron con una v2 previa a la definición final (user_id/indexes)
        3: (oldDoc: any) => oldDoc
      }
    },
    menu_items: {
      schema: menuItemSchema,
      migrationStrategies: {
        // v0 → v1: agrega es_bebida (nullable) a todos los items existentes
        1: (oldDoc: any) => ({ ...oldDoc, es_bebida: null }),
        // v1 → v2: precio variable (nullable)
        2: (oldDoc: any) => ({ ...oldDoc, precio_variable: null })
      }
    },
  }

  await db.addCollections(collectionsConfig)

  return db as unknown as RxDatabase<VerticalCollections>
}

export function startVerticalReplication(db: RxDatabase<VerticalCollections>) {
  const orgId = localStorage.getItem('pos_active_org_id')
  if (!orgId) return null

  const queryBuilder = ({ query }: { query: any }) => query.eq('organization_id', orgId)

  // IDs sintéticos locales que no existen en la tabla mesas de Supabase
  const isSyntheticMesaId = (id: string) =>
    id.startsWith('reserva_') || id.startsWith('delivery_') || id.startsWith('local_')

  // Elimina undefined pero conserva null para campos opcionales
  const stripUndefined = <T extends Record<string, unknown>>(doc: T) => {
    const clean: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(doc)) {
      if (value !== undefined) clean[key] = value
    }
    return clean as T
  }

  // Para comanda_items: garantiza que campos requeridos no sean null
  const normalizeComandaItem = (doc: any) => {
    const clean = stripUndefined(doc)
    if (!clean.updated_at) clean.updated_at = clean.created_at || new Date().toISOString()
    if (!clean.estado) clean.estado = 'pendiente'
    if (clean.pagado_cantidad === null) clean.pagado_cantidad = 0
    if (clean.cortesia_cantidad === null || clean.cortesia_cantidad === undefined) clean.cortesia_cantidad = 0
    if (clean.anulado === null || clean.anulado === undefined) clean.anulado = false
    return clean
  }

  // Para usuarios: garantiza que user_id nunca sea null (fallback al id legacy)
  // Algunas filas pueden llegar con user_id=null si el backfill en Supabase no las cubrió.
  // Sin este fallback RxDB rechaza el doc (user_id está en `required`) y el pull
  // de la colección falla, bloqueando awaitInitialReplication() para todos.
  const normalizeUsuario = (doc: any) => {
    const clean = stripUndefined(doc)
    if (!clean.user_id) clean.user_id = clean.id  // fallback: antes id == auth.uid()
    return clean
  }

  // El plugin de Supabase ignora push.handler en las opciones; construye el suyo propio.
  // Para sobreescribirlo hay que mutar replicationPrimitivesPush.handler post-creación.
  //
  // Un dispositivo recién vinculado arranca con RxDB local vacío. Con push y
  // pull corriendo en paralelo (live: true) desde el primer instante, cualquier
  // cambio local que ocurra antes de que el pull inicial complete podría
  // empujar hacia Supabase un estado incompleto, afectando a los demás
  // dispositivos ya sincronizados. `pushEnabled` bloquea todo push hasta que
  // `markInitialSyncDone()` confirme que el pull inicial de todas las
  // colecciones terminó (ver esperarSyncInicial más abajo).
  let pushEnabled = false
  const markInitialSyncDone = () => { pushEnabled = true }

  // Salvavidas contra deadlock: si al arrancar hay cambios locales
  // pendientes de push (ej. se editó algo justo antes de recargar), RxDB
  // intenta subirlos como parte de SU PROPIO ciclo de arranque, antes de
  // que awaitInitialReplication() resuelva. El guard de arriba rechaza ese
  // push con una excepción — pero esa misma excepción hace que RxDB nunca
  // termine de marcar el arranque como completo, así que
  // awaitInitialReplication() se queda colgada para siempre y el guard
  // nunca se libera solo. Este timeout rompe ese círculo: si el pull
  // inicial no logró desbloquear el push en un tiempo razonable, se
  // habilita de todas formas (mismo criterio que el catch() de abajo,
  // solo que sin depender de que la promesa llegue a resolver/rechazar).
  setTimeout(() => {
    if (!pushEnabled) {
      console.warn('[RxDB] timeout esperando sincronización inicial, habilitando push de todas formas')
      markInitialSyncDone()
    }
  }, 8000)

  // Tablas donde varios equipos editan el mismo documento a la vez (ver makePushHandler).
  const CAMPOS_POR_TABLA = new Set(['comandas', 'comanda_items', 'mesas', 'habitacion_cuentas'])

  // Freno contra bucles: si el MISMO parche (mismos campos y valores) del mismo documento vuelve a salir en menos de 60 s, ya está
  // aplicado en el servidor y repetirlo solo genera un evento de Realtime para todos los equipos. El 6-nov-2026 un bucle así escribió
  // ~90.000 veces las mismas comandas desde un navegador (~545 MB de egress de Realtime en un día).
  const ultimosParches = new Map<string, { firma: string; t: number; repeticiones: number }>()

  const makePushHandler = (tableName: string, transformRow?: (doc: Record<string, unknown>) => Record<string, unknown>) =>
    async (rows: Array<{ newDocumentState: any; assumedMasterState: any }>) => {
      if (!pushEnabled) throw new Error('push suspendido: esperando sincronización inicial')
      // Offline: no intentar push, lanzar para que RxDB reintente después
      if (!navigator.onLine) throw new Error('offline')

      // Push por campos (solo estas tablas, donde varios equipos pueden editar a la vez): un documento que el dispositivo ya conocía se
      // sube como un PARCHE con únicamente lo que cambió, para no pisar con la copia entera lo que otro equipo cambió en otros campos
      // (total, estado, cantidades_snapshot…). Un documento sin versión conocida (alta, o réplica reiniciada) se sube solo si no existe:
      // sin saber qué cambió no se puede sobrescribir lo que ya hay en el servidor. `pos_push_completo=1` en localStorage vuelve al
      // comportamiento anterior en ese equipo (upsert del documento completo).
      const porCampos = CAMPOS_POR_TABLA.has(tableName) && localStorage.getItem('pos_push_completo') !== '1'
      const limpiar = (doc: Record<string, unknown>) => stripUndefined(transformRow ? transformRow({ ...doc }) : { ...doc })
      const altas = porCampos ? rows.filter(r => !r.assumedMasterState) : rows
      const parches: Array<{ id: string; cambios: Record<string, unknown>; completo: Record<string, unknown> }> = []
      if (porCampos) {
        for (const r of rows) {
          if (!r.assumedMasterState) continue
          const completo = limpiar(r.newDocumentState)
          const cambios = camposCambiados(completo, limpiar(r.assumedMasterState))
          if (cambios) parches.push({ id: String(completo.id), cambios, completo })
        }
      }

      const toUpsert = altas
        .map(r => ({ ...r.newDocumentState }))
        .map(doc => transformRow ? transformRow(doc) : doc)
        .map(doc => stripUndefined(doc))

      if (toUpsert.length === 0 && parches.length === 0) return []

      let maxRetries = 3;
      let retryDelay = 1000;

      while (maxRetries >= 0) {
        if (tableName === 'comanda_items') {
          const comandaIds = [...new Set(
            toUpsert
              .map(doc => String(doc.comanda_id || ''))
              .filter(Boolean)
          )]

          if (comandaIds.length > 0) {
            const { data: parents, error: parentsError } = await supabase
              .from('comandas')
              .select('id')
              .in('id', comandaIds)
              .eq('organization_id', orgId)

            if (parentsError) {
              if (parentsError.message?.includes('fetch') || parentsError.code === 'PGRST') {
                throw new Error(parentsError.message)
              }
              console.warn('[Push comanda_items] no se pudo verificar padre:', parentsError.message, parentsError.code)
              return []
            }

            const existingParentIds = new Set((parents || []).map((row: any) => row.id))
            const missingParentIds = comandaIds.filter(id => !existingParentIds.has(id))

            if (missingParentIds.length > 0) {
              const parentsToBootstrap = []
              for (const id of missingParentIds) {
                const localParent = await db.comandas.findOne(id).exec()
                const parentJson = localParent?.toJSON?.()
                if (parentJson && !parentJson._deleted) {
                  parentsToBootstrap.push(stripUndefined(parentJson))
                }
              }

              // Con tope de intentos: si tras subir el padre la consulta sigue sin verlo (otra organización, RLS…), antes este
              // `continue` repetía la misma consulta sin fin y saturaba la red y la consola.
              if (parentsToBootstrap.length > 0 && maxRetries > 0) {
                const { error: bootstrapError } = await supabase
                  .from('comandas')
                  .upsert(parentsToBootstrap.map(stripUndefined), { onConflict: 'id' })

                if (bootstrapError) {
                  if (bootstrapError.message?.includes('fetch') || bootstrapError.code === 'PGRST') {
                    throw new Error(bootstrapError.message)
                  }
                  console.warn('[Push comanda_items] no se pudo bootstrappear padre:', bootstrapError.message, bootstrapError.code)
                  return []
                }

                maxRetries--
                continue
              }

              if (maxRetries > 0) {
                await new Promise(r => setTimeout(r, retryDelay))
                retryDelay *= 2
                maxRetries--
                continue
              }

              console.warn('[Push comanda_items] parent comanda inexistente en local, se omite temporalmente:', missingParentIds)
              return []
            }
          }
        }

        if (tableName === 'comandas') {
          for (const doc of toUpsert) {
            const mId = String(doc.mesa_id ?? '');
            if (isSyntheticMesaId(mId)) {
              // Asegurar que existe la mesa en Supabase antes de insertar la comanda
              await supabase.from('mesas').upsert({
                id: mId,
                nombre: mId.startsWith('reserva_') ? 'Reserva' : (mId.startsWith('delivery_') ? 'Delivery' : 'Local'),
                estado: 'libre',
                piso: 'Reservas',
                capacidad: 0,
                organization_id: doc.organization_id || orgId || '',
                _deleted: false,
                _modified: new Date().toISOString()
              }, { onConflict: 'id' });
            }
          }
        }

        // Altas: con push por campos no se sobrescribe un documento que ya existe en el servidor (ignoreDuplicates).
        let error: { code?: string; message?: string } | null = null
        if (toUpsert.length > 0) {
          ({ error } = await supabase
            .from(tableName)
            .upsert(toUpsert, porCampos ? { onConflict: 'id', ignoreDuplicates: true } : { onConflict: 'id' }))
        }

        // Parches: un UPDATE por documento con solo los campos cambiados. Si la fila no existe todavía (el alta no llegó), se sube completa.
        if (!error) {
          for (const parche of parches) {
            const { updated_at: _fecha, ...cambiosSinFecha } = parche.cambios
            const firma = JSON.stringify(cambiosSinFecha)
            const claveParche = `${tableName}:${parche.id}`
            const previo = ultimosParches.get(claveParche)
            if (previo && previo.firma === firma && Date.now() - previo.t < 60_000) {
              previo.repeticiones++
              if (previo.repeticiones === 3) console.warn(`[Push ${tableName}] parche repetido omitido (posible bucle):`, parche.id, Object.keys(cambiosSinFecha))
              continue
            }
            const { data, error: errorParche } = await supabase
              .from(tableName)
              .update(parche.cambios)
              .eq('id', parche.id)
              .select('id')
            if (errorParche) { error = errorParche; break }
            if (!data || data.length === 0) {
              const { error: errorAlta } = await supabase.from(tableName).upsert(parche.completo, { onConflict: 'id', ignoreDuplicates: true })
              if (errorAlta) { error = errorAlta; break }
            }
            ultimosParches.set(claveParche, { firma, t: Date.now(), repeticiones: 0 })
            if (ultimosParches.size > 2000) ultimosParches.delete(ultimosParches.keys().next().value as string)
          }
        }

        if (error) {
          if (error.code === '23503' && maxRetries > 0) {
            // Error de clave foránea. Probablemente el padre (ej. comanda) aún no se sincroniza.
            // Esperamos un momento y reintentamos sin lanzar error a RxDB para evitar spam.
            await new Promise(r => setTimeout(r, retryDelay));
            retryDelay *= 2;
            maxRetries--;
            continue;
          }

          // Errores de red o de clave foránea temporal (si agotó reintentos): lanzar para que RxDB reintente a nivel superior
          if (error.message?.includes('fetch') || error.code === 'PGRST' || error.code === '23503') {
            throw new Error(error.message)
          }
          // Errores de datos (validación, columna faltante, etc.): no se puede
          // reintentar sin intervención, pero descartar el doc en silencio deja
          // datos "atascados" para siempre en local sin que nadie se entere
          // (pasó con menu_items cuando faltaba la columna es_bebida). Se marca
          // como error de la colección para que quede visible en el panel de
          // sync de Ajustes, en vez de solo un console.warn.
          const dataErrorMsg = `${error.message} (código ${error.code || 's/c'})`
          console.warn(`[Push ${tableName}] descartado:`, dataErrorMsg)
          lastCollectionError[tableName] = dataErrorMsg
          return []
        }
        return []
      }
      return []
    }

  // El plugin llama this.push.handler internamente. Mutamos esa propiedad para
  // reemplazar el handler por nuestro upsert antes de que start() sea invocado.
  const patchPush = (state: any, handler: ReturnType<typeof makePushHandler>) => {
    if (state?.push) {
      state.push.handler = handler
    }
    return state
  }

  const replicaBase = { live: true, waitForLeadership: false }

  // cliente_id es uuid en Postgres pero solo string|null en el schema local:
  // un valor sentinel o mal ingresado (ej. un teléfono/documento escrito ahí
  // por error) rompe el upsert entero con "invalid input syntax for type
  // uuid" (22P02), y ese error cae en la rama silenciosa de makePushHandler
  // dejando el documento atascado sin sincronizar y sin rastro visible. Se
  // descarta el campo en vez de bloquear el push si no tiene forma de uuid.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const stripInvalidUuid = (doc: Record<string, unknown>, field: string) => {
    const value = doc[field]
    if (typeof value === 'string' && !UUID_RE.test(value)) {
      console.warn(`[Push] campo "${field}" con valor no-uuid descartado antes de subir:`, value)
      delete doc[field]
    }
  }

  const sanitizeComandaDoc = (doc: Record<string, unknown>) => {
    const clean = { ...doc }
    stripInvalidUuid(clean, 'cliente_id')
    return clean
  }

  const mesas = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'mesas',
    client: supabase,
    collection: db.mesas,
    replicationIdentifier: `mesas-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('mesas'))

  const comandas = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'comandas',
    client: supabase,
    collection: db.comandas,
    replicationIdentifier: `comandas-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('comandas', sanitizeComandaDoc))

  const items = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'comanda_items',
    client: supabase,
    collection: db.comanda_items,
    replicationIdentifier: `comanda_items-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: normalizeComandaItem },
    push: { batchSize: 100 }
  }), makePushHandler('comanda_items'))

  const pisos = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'pisos',
    client: supabase,
    collection: db.pisos,
    replicationIdentifier: `pisos-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('pisos'))

  const habitacionCuentas = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'habitacion_cuentas',
    client: supabase,
    collection: db.habitacion_cuentas,
    replicationIdentifier: `habitacion_cuentas-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('habitacion_cuentas'))

  const reservas = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'reservas',
    client: supabase,
    collection: db.reservas,
    replicationIdentifier: `reservas-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('reservas'))

  const pagos = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'pagos',
    client: supabase,
    collection: db.pagos,
    replicationIdentifier: `pagos-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('pagos'))

  const sanitizeVentaDoc = (doc: Record<string, unknown>) => {
    const clean = { ...doc }
    delete clean.documento_nombre
    delete clean.documento_url
    stripInvalidUuid(clean, 'cliente_id')
    return clean
  }

  const ventas = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'ventas',
    client: supabase,
    collection: db.ventas,
    replicationIdentifier: `ventas-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('ventas', sanitizeVentaDoc))

  const ajustesIva = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'ajustes_iva',
    client: supabase,
    collection: db.ajustes_iva,
    replicationIdentifier: `ajustes_iva-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('ajustes_iva'))

  // usuarios: SOLO pull. Las mutaciones van por la Edge Function manage-users
  // (RLS bloquea escrituras directas desde el cliente).
  const usuarios = replicateSupabase({
    ...replicaBase,
    tableName: 'usuarios',
    client: supabase,
    collection: db.usuarios,
    replicationIdentifier: `usuarios-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: normalizeUsuario }
  })

  const categorias = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'categorias',
    client: supabase,
    collection: db.categorias,
    replicationIdentifier: `categorias-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('categorias'))

  const clientes = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'clientes',
    client: supabase,
    collection: db.clientes,
    replicationIdentifier: `clientes-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('clientes'))

  const menuItems = patchPush(replicateSupabase({
    ...replicaBase,
    tableName: 'menu_items',
    client: supabase,
    collection: db.menu_items,
    replicationIdentifier: `menu_items-supabase-${orgId}`,
    pull: { batchSize: 100, queryBuilder, modifier: stripUndefined },
    push: { batchSize: 100 }
  }), makePushHandler('menu_items'))

  const allReplications = [clientes, categorias, mesas, comandas, items, pisos, habitacionCuentas, reservas, pagos, ventas, ajustesIva, usuarios, menuItems]

  // Espera el primer pull de TODAS las colecciones antes de habilitar el push.
  // Si el dispositivo está offline o el pull inicial falla, no bloqueamos para
  // siempre: awaitInitialReplication() de RxDB se resuelve igual apenas hay
  // datos disponibles (vacíos si no hay red), así que el push se habilita en
  // cuanto la replicación logra completar un ciclo, con o sin conexión al
  // vincular. El objetivo es solo evitar la ventana de carrera del primer
  // instante, no exigir sincronización perfecta antes de operar.
  const nombresReplicas = ['clientes', 'categorias', 'mesas', 'comandas', 'items', 'pisos', 'habitacionCuentas', 'reservas', 'pagos', 'ventas', 'ajustesIva', 'usuarios', 'menuItems']
  reiniciarProgresoInicial(nombresReplicas)
  // Cada colección avisa al terminar su primer pull (para la pantalla de «Sincronizando…»); un fallo suelto no frena a las demás.
  initialSyncPromise = Promise.all(allReplications.map((state: any, i: number) => Promise.resolve(state?.awaitInitialReplication?.()).catch(() => undefined).then(() => marcarReplicaInicial(nombresReplicas[i]))))
    .then(() => { markInitialSyncDone() })
    .catch((err: unknown) => {
      console.warn('[RxDB] error esperando sincronización inicial, habilitando push de todas formas:', err)
      markInitialSyncDone()
    })

  // Indicador visual por comanda (ver estadoSyncComanda): se alimenta de lo que sube, lo que llega y los cambios locales.
  try {
    const pares: Array<[string, any, any]> = [['comandas', comandas, db.comandas], ['comanda_items', items, db.comanda_items]]
    for (const [col, replica, coleccion] of pares) {
      const comandaDe = (d: any): string => (col === 'comandas' ? d?.id : d?.comanda_id) || ''
      const huella = (d: any) => `${col}:${d?.id}:${msFecha(d?.updated_at)}`
      replica?.sent$?.subscribe((d: any) => {
        const id = comandaDe(d)
        huellasEnviadas.set(huella(d), Date.now()); limpiarHuellas(huellasEnviadas)
        const locales = cambiosLocales.get(id)
        const pendiente = locales?.get(String(d?.id))
        if (locales && pendiente && msFecha(d?.updated_at) >= pendiente.updated_at) {
          locales.delete(String(d.id))
          if (locales.size === 0) cambiosLocales.delete(id)
        }
        if (id) avisarSyncComanda(id)
      })
      replica?.received$?.subscribe((d: any) => {
        huellasRecibidas.set(huella(d), Date.now()); limpiarHuellas(huellasRecibidas)
        const id = comandaDe(d)
        // Si el servidor ya tiene esa versión (o una más nueva), el cambio local pendiente de ese documento deja de estar pendiente.
        const localesDoc = cambiosLocales.get(id)
        const pendienteDoc = localesDoc?.get(String(d?.id))
        if (localesDoc && pendienteDoc && msFecha(d?.updated_at) >= pendienteDoc.updated_at) {
          localesDoc.delete(String(d.id))
          if (localesDoc.size === 0) cambiosLocales.delete(id)
          if (id) avisarSyncComanda(id)
        }
        if (!pushEnabled || !id || huellasEnviadas.has(huella(d))) return // sincronización inicial o eco de lo que subió este equipo
        recibidoHasta.set(id, Date.now() + SYNC_RECIBIDO_MS)
        avisarSyncComanda(id)
        setTimeout(() => avisarSyncComanda(id), SYNC_RECIBIDO_MS + 100)
      })
      // Comprobación definitiva: si un cambio sigue «pendiente», se le pregunta al servidor qué versión tiene. Si ya tiene esa o una más
      // nueva, el aviso era falso y se quita; si no, el cambio de verdad no ha subido y se sigue mostrando.
      const verificarPendiente = async (colServidor: string, comandaId: string, docId: string, updatedMs: number, intento: number): Promise<void> => {
        const pendiente = cambiosLocales.get(comandaId)?.get(docId)
        if (!pendiente || pendiente.updated_at !== updatedMs || !navigator.onLine) return
        const { data, error } = await supabase.from(colServidor).select('updated_at').eq('id', docId).maybeSingle()
        if (!error && data && msFecha(data.updated_at) >= updatedMs) {
          const locales = cambiosLocales.get(comandaId)
          locales?.delete(docId)
          if (locales && locales.size === 0) cambiosLocales.delete(comandaId)
          avisarSyncComanda(comandaId)
          return
        }
        if (intento < 6) setTimeout(() => { void verificarPendiente(colServidor, comandaId, docId, updatedMs, intento + 1) }, 8000)
      }
      coleccion?.$?.subscribe((ev: any) => {
        const d = ev?.documentData
        const id = comandaDe(d)
        if (!id || !pushEnabled) return
        // Un cambio que llegó por la descarga también dispara este evento: se espera un instante a que received$ lo marque.
        setTimeout(() => {
          if (huellasRecibidas.has(huella(d)) || huellasEnviadas.has(huella(d))) return
          let locales = cambiosLocales.get(id)
          if (!locales) { locales = new Map(); cambiosLocales.set(id, locales) }
          locales.set(String(d.id), { updated_at: msFecha(d.updated_at), desde: locales.get(String(d.id))?.desde ?? Date.now() })
          avisarSyncComanda(id)
          setTimeout(() => avisarSyncComanda(id), SYNC_PENDIENTE_MS + 100)
          setTimeout(() => avisarSyncComanda(id), SYNC_AUTOCURA_MS + 100) // reevalúa por si era un falso aviso
          setTimeout(() => { void verificarPendiente(col, id, String(d.id), msFecha(d.updated_at), 0) }, 4000)
        }, 800)
      })
    }
  } catch (e) {
    console.warn('[RxDB] indicador de sincronización por comanda no disponible:', e)
  }

  return { clientes, categorias, mesas, comandas, items, pisos, habitacionCuentas, reservas, pagos, ventas, ajustesIva, usuarios, menuItems }
}

function stopVerticalReplication() {
  if (verticalReplicationState) {
    try {
      Object.values(verticalReplicationState).forEach((state: any) => {
        state?.cancel?.()
      })
    } catch (err) {
      console.warn('Error al cancelar réplica vertical:', err)
    }
  }
  verticalReplicationState = null
  verticalReplicationOrgId = null
}

export async function initVerticalRxDb() {
  // Si hay un reset (desvinculación) en curso, esperarlo primero: si
  // procediéramos ahora, podríamos capturar verticalDbPromise justo antes
  // de que el reset la destruya y terminar devolviendo una instancia ya
  // destruida (RxDB DB9).
  if (resetInFlight) await resetInFlight
  // Si ya hay una inicialización en curso, todas las llamadas concurrentes
  // esperan esa misma promesa en vez de correr el bloque de abajo en paralelo.
  if (initInFlight) return initInFlight
  initInFlight = initVerticalRxDbInner()
  try {
    return await initInFlight
  } finally {
    initInFlight = null
  }
}

async function initVerticalRxDbInner() {
  if (suspendHooks) {
    // compat flag para el reset viejo
  }
  if (!verticalDbPromise) {
    const creation = createVerticalRxDb()
    verticalDbPromise = creation
    // Si la creación falla, limpiar el singleton: si quedara apuntando a una
    // promesa rechazada, todos los initVerticalRxDb() posteriores (hooks de
    // React incluidos) re-fallarían en cascada con el mismo error sin
    // posibilidad de reintento.
    creation.catch(() => {
      if (verticalDbPromise === creation) verticalDbPromise = null
    })
  }

  const db = await verticalDbPromise
  const currentOrgId = localStorage.getItem('pos_active_org_id') || null
  if (verticalReplicationOrgId !== currentOrgId) {
    stopVerticalReplication()
  }

  if (!verticalReplicationState && currentOrgId) {
    verticalReplicationState = startVerticalReplication(db)
    verticalReplicationOrgId = currentOrgId
    if (verticalReplicationState) {
      Object.entries(verticalReplicationState).forEach(([name, state]: [string, any]) => {
        state?.error$?.subscribe((err: any) => {
          const msg = err?.message || err?.parameters?.errors?.message || ''
          const isNetworkError = msg.includes('fetch') || msg.includes('offline') || msg.includes('network') || !navigator.onLine
          // Carrera benigna: el pull y el stream realtime escriben a la vez el
          // mismo doc en la meta de replicación (409 en replication-down-write-meta).
          // Los datos ya quedaron guardados y RxDB reintenta solo: no es un error
          // de sync, y marcarlo ponía la colección (y el botón de sync) en rojo.
          const writeErr = err?.parameters?.writeError
          const isMetaConflict = err?.code === 'RC_PULL'
            && writeErr?.status === 409
            && writeErr?.context === 'replication-down-write-meta'
          if (isMetaConflict) {
            return
          }
          if (!isNetworkError) {
            console.error(`[RxDB Sync ERROR] ${name}:`, err)
            lastCollectionError[name] = msg || 'error'
          } else {
            // errores de red no son errores de datos — no los mostramos
            lastCollectionError[name] = null
          }
          refreshCollectionStatus()
        })
        state?.active$?.subscribe((isActive: boolean) => {
          // al volver a estar activo, limpiar error previo de red
          if (isActive) lastCollectionError[name] = null
          refreshCollectionStatus()
        })
        lastCollectionError[name] = null
        state?.reSync?.()
      })

      // Al recuperar conexión, forzar resync inmediato en todas las colecciones
      const handleOnline = () => {
        emitSyncStatus({ online: true, supabaseOk: null })
        if (verticalReplicationState) {
          Object.values(verticalReplicationState).forEach((state: any) => state?.reSync?.())
        }
        reconciliarMesasDeHabitacion(db).catch((err: unknown) => {
          console.warn('[RxDB] no se pudo reconciliar mesas de habitación:', err)
        })
        pingSyncStatus()
      }
      const handleOffline = () => emitSyncStatus({ online: false, supabaseOk: false })
      window.addEventListener('online', handleOnline)
      window.addEventListener('offline', handleOffline)

      // Respaldo del tiempo real: si el WebSocket se cae sin que el dispositivo
      // pierda internet (tablet dormida, red inestable), ningún evento dispara un
      // resync y los cambios de otros dispositivos tardan en llegar. Se resincroniza
      // al volver a la pestaña y cada 45 s mientras esté visible y con red. reSync
      // es el mismo mecanismo que ya usa 'online'; con todo al día no trae nada.
      let ultimoResync = 0
      const resincronizarSiProcede = () => {
        if (document.visibilityState !== 'visible' || !navigator.onLine || !verticalReplicationState) return
        const ahora = Date.now()
        if (ahora - ultimoResync < 15_000) return
        ultimoResync = ahora
        Object.values(verticalReplicationState).forEach((state: any) => state?.reSync?.())
      }
      document.addEventListener('visibilitychange', resincronizarSiProcede)
      setInterval(resincronizarSiProcede, 45_000)
    }
  }

  return db
}

export async function getVerticalRxDb() {
  return initVerticalRxDb()
}

/**
 * Destruye por completo la base de datos local (storage incluido), sin dejar
 * rastros replicables. Para usar al desvincular el dispositivo.
 *
 * IMPORTANTE: no usar `.find().remove()` por colección para "limpiar" — eso
 * crea borrados lógicos (_deleted: true) que la replicación interpreta como
 * cambios locales pendientes y los EMPUJA a Supabase al re-vincular,
 * borrando los datos reales de la organización para todos los dispositivos.
 * (Ese fue el bug que vació las organizaciones al vincular un dispositivo.)
 */
export async function resetLocalDatabase() {
  let releaseLock: () => void = () => {}
  resetInFlight = new Promise<void>(resolve => { releaseLock = resolve })
  try {
    // Si una inicialización ya está en vuelo, dejarla terminar antes de
    // destruir — evita destruir una DB a mitad de arranque de la replicación.
    if (initInFlight) {
      try { await initInFlight } catch { /* initVerticalRxDb ya loguea sus propios errores */ }
    }
    stopVerticalReplication()
    if (verticalDbPromise) {
      try {
        const db = await verticalDbPromise
        await db.remove()
      } catch (e) {
        console.warn('[RxDB] error destruyendo base local durante desvinculación:', e)
      }
    }
    verticalDbPromise = null
    initInFlight = null
    initialSyncPromise = null
  } finally {
    releaseLock()
    resetInFlight = null
  }
  // Notifica a los hooks de React que la DB fue destruida y deben
  // re-suscribirse a la nueva instancia cuando se recree.
  bumpDbEpoch()
}

/**
 * Espera a que el primer pull de todas las colecciones complete (con datos
 * si hay red, o de inmediato si no la hay). Pensada para mostrar una
 * pantalla de "Sincronizando…" tras vincular un dispositivo nuevo, antes de
 * dejarlo operar — así nunca se ve la app vacía mientras el pull real sigue
 * en curso. Debe llamarse después de initVerticalRxDb().
 */
export async function waitForInitialSync(timeoutMs = 15_000): Promise<void> {
  if (!initialSyncPromise) return
  // Race: resolvemos en cuanto el pull termina O pasado el timeout, lo que ocurra
  // primero. Sin timeout, un error de red en una colección podría colgar la pantalla
  // de "Sincronizando..." para siempre.
  await Promise.race([
    initialSyncPromise,
    new Promise<void>(resolve => setTimeout(resolve, timeoutMs))
  ])
}

/** Avance del primer pull al vincular un dispositivo: cuántas colecciones hay y cuáles ya terminaron. */
export type ProgresoInicial = { total: number; listas: string[] }
let progresoInicial: ProgresoInicial = { total: 0, listas: [] }
const progresoListeners = new Set<(p: ProgresoInicial) => void>()
function emitirProgreso() { progresoListeners.forEach((fn) => fn(progresoInicial)) }
function reiniciarProgresoInicial(nombres: string[]) { progresoInicial = { total: nombres.length, listas: [] }; emitirProgreso() }
function marcarReplicaInicial(nombre: string) {
  if (progresoInicial.listas.includes(nombre)) return
  progresoInicial = { ...progresoInicial, listas: [...progresoInicial.listas, nombre] }
  emitirProgreso()
}
export function subscribeProgresoInicial(fn: (p: ProgresoInicial) => void): () => void {
  progresoListeners.add(fn)
  fn(progresoInicial)
  return () => { progresoListeners.delete(fn) }
}

export type SyncStatus = {
  online: boolean
  supabaseOk: boolean | null  // null = no verificado todavía
  hasError: boolean
  errorCollections: string[]
  activePushQueue: number     // docs pendientes de push (estimado)
  collections: Record<string, { active: boolean; error: string | null; stopped: boolean }>
}

// Último error conocido por colección (Subject no guarda estado, lo guardamos aquí)
const lastCollectionError: Record<string, string | null> = {}

// Suscriptores externos al estado de sync
const syncStatusListeners = new Set<(s: SyncStatus) => void>()
let lastSyncStatus: SyncStatus = {
  online: navigator.onLine,
  supabaseOk: null,
  hasError: false,
  errorCollections: [],
  activePushQueue: 0,
  collections: {},
}

// ── Indicador visual de sincronización por comanda (solo informativo, no bloquea nada) ─────────────────────────────────────────
// Qué sabe este equipo de una comanda abierta: 'enviando' = tiene cambios locales que aún no subieron; 'pendiente' = llevan más de
// 15 s o no hay conexión; 'recibido' = llegó un cambio hecho por OTRO equipo (los ecos de lo que este mismo equipo subió se ignoran).
export type EstadoSyncComanda = 'normal' | 'enviando' | 'pendiente' | 'recibido'
const SYNC_PENDIENTE_MS = 15_000
const SYNC_RECIBIDO_MS = 3_000
const SYNC_AUTOCURA_MS = 20_000
const huellasEnviadas = new Map<string, number>()                  // `${col}:${id}:${updated_at en ms}` → cuándo se envió (para reconocer el eco)
const huellasRecibidas = new Map<string, number>()                 // lo mismo para lo que llegó por la descarga
const cambiosLocales = new Map<string, Map<string, { updated_at: number; desde: number }>>() // comandaId → docId → cambio sin enviar
const recibidoHasta = new Map<string, number>()
const oyentesSyncComanda = new Map<string, Set<() => void>>()

// El equipo escribe las fechas como «…Z» y el servidor las devuelve como «…+00:00»: comparadas como texto nunca coinciden, así que
// todo se compara en milisegundos.
const msFecha = (v: unknown): number => { const t = Date.parse(String(v ?? '')); return Number.isNaN(t) ? 0 : t }

function avisarSyncComanda(comandaId: string) { oyentesSyncComanda.get(comandaId)?.forEach(fn => fn()) }
function limpiarHuellas(mapa: Map<string, number>) {
  if (mapa.size < 500) return
  const limite = Date.now() - 120_000
  for (const [k, t] of mapa) if (t < limite) mapa.delete(k)
}

/** ¿Alguna réplica de comandas/ítems está enviando o recibiendo en este momento? */
function replicacionOcupada(): boolean {
  try {
    const r = verticalReplicationState as any
    return !!(r?.comandas?.subjects?.active?.getValue?.() || r?.items?.subjects?.active?.getValue?.())
  } catch { return false }
}

export function estadoSyncComanda(comandaId: string | undefined | null): EstadoSyncComanda {
  if (!comandaId) return 'normal'
  const locales = cambiosLocales.get(comandaId)
  if (locales && locales.size > 0) {
    const masViejo = Math.min(...[...locales.values()].map(c => c.desde))
    // Autocuración: con conexión, la réplica ociosa y el aviso viejo, no queda nada por enviar (el aviso era un falso positivo: p. ej. un
    // cambio llegado por la descarga que se tomó por local). Sin conexión se deja, porque ahí sí hay cambios que no han salido.
    if (navigator.onLine && Date.now() - masViejo > SYNC_AUTOCURA_MS && !replicacionOcupada()) {
      cambiosLocales.delete(comandaId)
    } else {
      return !navigator.onLine || Date.now() - masViejo > SYNC_PENDIENTE_MS ? 'pendiente' : 'enviando'
    }
  }
  return (recibidoHasta.get(comandaId) ?? 0) > Date.now() ? 'recibido' : 'normal'
}

/** Diagnóstico para la consola del navegador: `__syncPendientes()` lista los cambios que este equipo cree sin subir. */
if (typeof window !== 'undefined') {
  (window as any).__syncPendientes = () => [...cambiosLocales.entries()].flatMap(([comanda, docs]) =>
    [...docs.entries()].map(([doc, c]) => ({ comanda, doc, updated_at: new Date(c.updated_at).toISOString(), hace_s: Math.round((Date.now() - c.desde) / 1000), online: navigator.onLine })))
}

export function suscribirSyncComanda(comandaId: string, fn: () => void): () => void {
  let set = oyentesSyncComanda.get(comandaId)
  if (!set) { set = new Set(); oyentesSyncComanda.set(comandaId, set) }
  set.add(fn)
  return () => { set!.delete(fn); if (set!.size === 0) oyentesSyncComanda.delete(comandaId) }
}

export function subscribeSyncStatus(fn: (s: SyncStatus) => void): () => void {
  syncStatusListeners.add(fn)
  fn(lastSyncStatus)
  return () => syncStatusListeners.delete(fn)
}

function emitSyncStatus(patch: Partial<SyncStatus>) {
  lastSyncStatus = { ...lastSyncStatus, ...patch }
  syncStatusListeners.forEach(fn => fn(lastSyncStatus))
}

// Actualiza el estado derivado de los replicationStates activos
function refreshCollectionStatus() {
  if (!verticalReplicationState) return
  const collections: SyncStatus['collections'] = {}
  const errorCollections: string[] = []
  for (const [name, state] of Object.entries(verticalReplicationState) as any) {
    const s = state as any
    // subjects.active es BehaviorSubject<boolean>
    const isActive = s?.subjects?.active?.getValue?.() ?? false
    // isStopped es función; canceled$ también indica parada
    const isStopped = typeof s?.isStopped === 'function' ? s.isStopped() : (s?.subjects?.canceled?.getValue?.() ?? false)
    const errMsg = lastCollectionError[name] ?? null
    if (errMsg) errorCollections.push(name)
    collections[name] = { active: isActive, error: errMsg, stopped: isStopped }
  }
  emitSyncStatus({ collections, hasError: errorCollections.length > 0, errorCollections })
}

export async function pingSyncStatus() {
  emitSyncStatus({ online: navigator.onLine })
  if (!navigator.onLine) {
    emitSyncStatus({ supabaseOk: false })
    refreshCollectionStatus()
    return
  }
  try {
    const orgId = localStorage.getItem('pos_active_org_id')
    const { error } = await supabase.from('mesas').select('id').eq('organization_id', orgId).limit(1)
    emitSyncStatus({ supabaseOk: !error })
  } catch {
    emitSyncStatus({ supabaseOk: false })
  }
  refreshCollectionStatus()
}

// El push descarta en silencio los documentos que Supabase rechaza por un
// error de datos (p. ej. una columna que aún no existía) y RxDB los da por
// enviados: nunca se reintentan solos. Esto los vuelve a marcar como
// modificados para que se suban de nuevo — cuentas de habitación (todas las
// activas + recientes) y comandas de los últimos días. El upsert es idempotente.
export async function repushRecentLocalDocs(days = 7) {
  const db = await initVerticalRxDb()
  const since = new Date(Date.now() - days * 86400000).toISOString()
  const now = new Date().toISOString()

  const [cuentas, comandas] = await Promise.all([
    db.habitacion_cuentas.find({ selector: { _deleted: { $ne: true } } }).exec(),
    db.comandas.find({ selector: { _deleted: { $ne: true }, updated_at: { $gte: since } } }).exec(),
  ])

  for (const doc of cuentas as any[]) {
    if (doc.estado === 'activa' || (doc.updated_at ?? '') >= since) {
      await doc.incrementalPatch({ _modified: now })
    }
  }
  for (const doc of comandas as any[]) {
    await doc.incrementalPatch({ _modified: now })
  }
}

export async function forceSyncAll() {
  if (!verticalReplicationState) return
  try {
    await repushRecentLocalDocs()
  } catch (e) {
    console.warn('[forceSyncAll] no se pudieron reenviar los documentos recientes:', e)
  }
  Object.values(verticalReplicationState).forEach((state: any) => state?.reSync?.())
}

export async function diagnoseSyncState() {
  const orgId = localStorage.getItem('pos_active_org_id')
  console.group('[RxDB Sync Diagnostics]')
  console.log('orgId:', orgId)
  console.log('replicationState active:', !!verticalReplicationState)

  if (verticalReplicationState) {
    for (const [name, state] of Object.entries(verticalReplicationState) as any) {
      const s = state as any
      console.group(`  [${name}]`)
      console.log('  active:', s?.active)
      console.log('  error:', s?.error)
      console.log('  isStopped:', s?.isStopped)
      console.groupEnd()
    }
  }

  // Test directo a Supabase para mesas
  try {
    const { data, error } = await supabase.from('mesas').select('*').eq('organization_id', orgId).limit(3)
    console.log('Supabase mesas direct query:', { count: data?.length, error })
    if (data?.length) console.log('  sample row keys:', Object.keys(data[0]))
  } catch (e) {
    console.error('Supabase mesas query failed:', e)
  }

  // Test directo a Supabase para comanda_items
  try {
    const { data, error } = await supabase.from('comanda_items').select('*').eq('organization_id', orgId).limit(3)
    console.log('Supabase comanda_items direct query:', { count: data?.length, error })
    if (data?.length) console.log('  sample row keys:', Object.keys(data[0]))
  } catch (e) {
    console.error('Supabase comanda_items query failed:', e)
  }

  // Contar docs locales en RxDB
  const db = await initVerticalRxDb()
  const [mesasCount, comandasCount, itemsCount] = await Promise.all([
    db.mesas.count().exec(),
    db.comandas.count().exec(),
    db.comanda_items.count().exec()
  ])
  console.log('RxDB local counts:', { mesas: mesasCount, comandas: comandasCount, comanda_items: itemsCount })

  console.groupEnd()
}

// Lectura puntual (no reactiva) del IVA activo, para tomar un snapshot al
// crear una comanda. Mismo fallback que el hook reactivo `useIvaActivo`.
async function getIvaActivoSnapshot(db: Awaited<ReturnType<typeof initVerticalRxDb>>, orgId: string) {
  const doc = await db.ajustes_iva.findOne({
    selector: { activo: true, organization_id: orgId, _deleted: { $ne: true } }
  }).exec()
  if (!doc) return { porcentaje: 15, precios_con_iva: false }
  const data = doc.toJSON() as any
  return { porcentaje: data.porcentaje, precios_con_iva: !!data.precios_con_iva }
}

/**
 * Siguiente número de comanda de la organización: el mayor folio existente + 1
 * (contando también las borradas, que ya salieron en tickets). Un solo punto
 * para todos los orígenes (mesa, subcomanda, reserva): antes la reserva usaba
 * "cantidad de comandas + 1", que se repite en cuanto hay una comanda borrada
 * o de otra organización.
 */
export async function siguienteFolio(orgId?: string): Promise<number> {
  const db = await initVerticalRxDb()
  const org = orgId || getActiveOrgIdStrict()
  const docs = await db.comandas.find({ selector: { organization_id: org } }).exec()
  return docs.reduce((max: number, d: any) => Math.max(max, Number(d?.folio || 0)), 0) + 1
}

export async function createRxComanda(input: Omit<RxComanda, '_deleted' | '_modified' | 'updated_at' | 'created_at' | 'total' | 'confirmada'> & {
  created_at?: string
  updated_at?: string
  total?: number
  confirmada?: boolean
}) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  // Snapshot del IVA activo al momento de crear la comanda: así comandas ya
  // abiertas no se ven afectadas si luego cambia el IVA global, y comandas
  // nuevas siempre nacen con el IVA vigente en ese instante.
  const ivaSnapshot = (input.iva_porcentaje === undefined && input.iva_precios_con_iva === undefined)
    ? await getIvaActivoSnapshot(db, orgId)
    : null
  const created = await db.comandas.insert({
    ...input,
    organization_id: orgId,
    confirmada: input.confirmada ?? false,
    total: input.total ?? 0,
    created_at: input.created_at ?? now,
    updated_at: input.updated_at ?? now,
    iva_porcentaje: input.iva_porcentaje ?? ivaSnapshot?.porcentaje ?? null,
    iva_precios_con_iva: input.iva_precios_con_iva ?? ivaSnapshot?.precios_con_iva ?? null,
    _deleted: false,
    _modified: now
  } as RxComanda)
  return created
}

// Libera la mesa solo si ya no quedan comandas operativas en ella: en Mesa
// Múltiple, cerrar/cargar una subcomanda no debe liberar la mesa mientras
// haya otras abiertas.
export async function liberarMesaSiSinOperativas(mesaId: string) {
  const db = await initVerticalRxDb()
  const docs = await db.comandas.find({ selector: { mesa_id: mesaId, _deleted: { $ne: true } } }).exec()
  const operativas = docs.map((d: any) => d.toJSON()).filter((c: any) => isOperativeComanda(c))
  // Si queda alguna comanda operativa (incluidas subcomandas vacías de Mesa
  // Múltiple) la mesa sigue ocupada: las vacías ya no se descartan solas, se
  // cierran a mano con "Cerrar mesa".
  if (operativas.length > 0) return
  await updateRxMesa(mesaId, { estado: 'libre' })
}

export async function updateRxComanda(id: string, patch: Partial<RxComanda>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.comandas.findOne(id).exec(true)
  // Al cerrarla (o facturarla) la comanda queda con el IVA que tenía: una comanda sin IVA propio (creada antes de que se guardara) lo
  // seguiría del IVA activo, y su historia cambiaría si el IVA del sistema cambia.
  let congelarIva: { iva_porcentaje: number; iva_precios_con_iva: boolean } | null = null
  const actual = doc.toJSON() as RxComanda
  if ((patch.estado === 'cerrado' || patch.estado === 'facturado') && actual.iva_porcentaje == null && patch.iva_porcentaje === undefined) {
    const snap = await getIvaActivoSnapshot(db, actual.organization_id)
    congelarIva = { iva_porcentaje: snap.porcentaje, iva_precios_con_iva: snap.precios_con_iva }
  }
  const result = await doc.update({
    $set: {
      ...patch,
      ...(congelarIva ?? {}),
      updated_at: new Date().toISOString(),
      _modified: new Date().toISOString()
    }
  } as any)
  return result
}

export async function createRxComandaItem(input: Omit<RxComandaItem, '_deleted' | '_modified' | 'updated_at' | 'created_at'> & {
  created_at?: string
  updated_at?: string
}) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  const created = await db.comanda_items.insert({
    ...input,
    organization_id: orgId,
    nota: input.nota ?? null,
    pagado_cantidad: input.pagado_cantidad ?? 0,
    created_at: input.created_at ?? now,
    updated_at: input.updated_at ?? now,
    _deleted: false,
    _modified: now
  } as RxComandaItem)
  return created
}

export async function updateRxComandaItem(id: string, patch: Partial<RxComandaItem>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.comanda_items.findOne(id).exec(true)
  const result = await doc.update({
    $set: {
      ...patch,
      updated_at: new Date().toISOString(),
      _modified: new Date().toISOString()
    }
  } as any)
  return result
}

// Mesa Múltiple: mueve un ítem (o parte de sus unidades) a otra subcomanda de
// la misma mesa. Conserva lo ya enviado a cocina: lo que cocina ya recibió no
// debe volver a salir como "nuevo" en la comanda destino.
export async function moverItemASubcomanda(itemId: string, destComandaId: string, cantidad?: number) {
  const db = await initVerticalRxDb()
  const orgId = getActiveOrgIdStrict()
  const itemDoc = await db.comanda_items.findOne(itemId).exec(true)
  const item = itemDoc.toJSON() as RxComandaItem
  if (item.comanda_id === destComandaId) return
  if (item.anulado) throw new Error('No se puede mover un ítem anulado')
  if ((item.pagado_cantidad || 0) > 0) throw new Error('No se puede mover un ítem con unidades pagadas')
  if ((item.cortesia_cantidad || 0) > 0) throw new Error('No se puede mover un ítem con cortesía')

  const srcDoc = await db.comandas.findOne(item.comanda_id).exec(true)
  const destDoc = await db.comandas.findOne(destComandaId).exec(true)
  const src = srcDoc.toJSON() as any
  const dest = destDoc.toJSON() as any
  if (src.mesa_id !== dest.mesa_id) throw new Error('La subcomanda destino es de otra mesa')

  // Las fechas se comparan como instante: el equipo las escribe «…Z» y el servidor las devuelve «…+00:00».
  const ms = (v: unknown): number => { const t = Date.parse(String(v ?? '')); return Number.isNaN(t) ? 0 : t }

  const cant = Math.max(1, Math.min(cantidad ?? item.cantidad, item.cantidad))
  const parse = (c: any): Record<string, number> => {
    try { return c.cantidades_snapshot ? JSON.parse(c.cantidades_snapshot) : {} } catch { return {} }
  }
  const srcSnap = parse(src)
  const destSnap = parse(dest)

  // Unidades del ítem que cocina ya recibió en la comanda origen.
  const enviadoOrigen = src.confirmada_at && item.created_at && ms(item.created_at) <= ms(src.confirmada_at)
    ? item.cantidad
    : Math.min(item.cantidad, srcSnap[item.id] ?? 0)
  // Se mueven primero las unidades aún no enviadas.
  const enviadoMovido = Math.max(0, cant - (item.cantidad - enviadoOrigen))

  const now = new Date().toISOString()
  const destItems = await db.comanda_items.find({
    selector: { comanda_id: destComandaId, _deleted: { $ne: true } }
  }).exec()
  // Las líneas «parte» de un reparto de valor no van a cocina: no cuentan como productos pendientes.
  const destTieneOtros = destItems.some((d: any) => { const j = d.toJSON(); return !j.anulado && !esParteRepartida(j) })

  // Un ítem ya enviado no puede caer en una subcomanda con productos sin
  // enviar y sin ningún envío previo: cocina lo recibiría repetido en el
  // siguiente ticket. Primero hay que enviar lo pendiente de esa cuenta.
  if (enviadoMovido > 0 && !dest.confirmada_at && destTieneOtros) {
    throw new Error(`Primero envía a cocina los productos pendientes de ${dest.subcomanda_nombre || 'esa cuenta'}`)
  }

  // created_at decide si cocina lo considera enviado en la comanda destino.
  let createdAt = item.created_at || now
  const destPatch: Record<string, unknown> = {}
  if (enviadoMovido > 0) {
    if (dest.confirmada_at) {
      if (ms(createdAt) > ms(dest.confirmada_at)) createdAt = dest.confirmada_at
      // La cuenta con envío previo debe figurar confirmada: sin la marca sus productos enviados se verían pendientes.
      if (!dest.confirmada) destPatch.confirmada = true
    } else if (!destTieneOtros) {
      destPatch.confirmada = true
      destPatch.confirmada_at = src.confirmada_at
      if (ms(createdAt) > ms(src.confirmada_at)) createdAt = src.confirmada_at
    }
  } else if (dest.confirmada_at && ms(createdAt) <= ms(dest.confirmada_at)) {
    createdAt = now
  }

  const movidoId = cant === item.cantidad ? item.id : crypto.randomUUID()
  // Destino: si solo parte de lo movido ya estaba enviado, el resto sale como nuevo. Si estaba enviado completo (o nada), la cuenta no debe
  // conservar una entrada vieja del mismo producto en su snapshot: una entrada en 0 (de cuando el producto salió de esa cuenta) lo haría
  // aparecer como pendiente al volver y cocina lo recibiría repetido.
  if (dest.confirmada_at || destPatch.confirmada_at) {
    if (enviadoMovido > 0 && enviadoMovido < cant) {
      destSnap[movidoId] = enviadoMovido
      destPatch.cantidades_snapshot = JSON.stringify(destSnap)
    } else if (destSnap[movidoId] !== undefined) {
      delete destSnap[movidoId]
      destPatch.cantidades_snapshot = JSON.stringify(destSnap)
    }
  }

  // ORDEN: primero el destino (queda confirmado), después el ítem y al final el origen. Así, si algo falla a medias, nunca queda un
  // ítem enviado dentro de una cuenta sin confirmar (se vería pendiente y cocina lo recibiría repetido). incrementalPatch reintenta si
  // la réplica reescribe el documento justo en ese instante (con update() eso daba un conflicto y dejaba el movimiento a medias).
  if (Object.keys(destPatch).length > 0) {
    await destDoc.incrementalPatch({ ...destPatch, updated_at: now, _modified: now } as any)
  }

  if (movidoId === item.id) {
    await itemDoc.incrementalPatch({ comanda_id: destComandaId, created_at: createdAt, updated_at: now, _modified: now } as any)
  } else {
    const { _rev, _attachments, _meta, ...base } = item as any
    await db.comanda_items.insert({
      ...base,
      id: movidoId,
      comanda_id: destComandaId,
      cantidad: cant,
      created_at: createdAt,
      updated_at: now,
      organization_id: orgId,
      _deleted: false,
      _modified: now,
    } as RxComandaItem)
    await itemDoc.incrementalPatch({ cantidad: item.cantidad - cant, updated_at: now, _modified: now } as any)
  }

  // Snapshots: el origen ya no debe esperar más unidades de las que tiene. Si el producto salió completo se borra su entrada (dejarla en 0
  // hacía que, al volver a esa cuenta, se tomara por un producto sin enviar).
  const restante = item.cantidad - cant
  if (srcSnap[item.id] !== undefined && srcSnap[item.id] > restante) {
    if (restante === 0) delete srcSnap[item.id]
    else srcSnap[item.id] = restante
    await srcDoc.incrementalPatch({ cantidades_snapshot: JSON.stringify(srcSnap), updated_at: now, _modified: now } as any)
  }
}

// ── Reparto del valor de un plato entre subcomandas ─────────────────────────
// El plato (o `cantidad` de sus unidades) queda en su cuenta a $0 —sigue siendo
// real para cocina— y cada subcomanda destino recibe una línea "parte" con su
// fracción del valor, en partes iguales a centavos. Las partes no van a cocina
// y el reparto se puede deshacer mientras ninguna esté cobrada.
const ESTADOS_CERRADOS = ['cerrado', 'facturado', 'anulada']

export async function repartirItemEntreSubcomandas(itemId: string, destComandaIds: string[], cantidad?: number) {
  const db = await initVerticalRxDb()
  const orgId = getActiveOrgIdStrict()
  const itemDoc = await db.comanda_items.findOne(itemId).exec(true)
  const item = itemDoc.toJSON() as RxComandaItem
  if (item.anulado) throw new Error('No se puede repartir un ítem anulado')
  if ((item.pagado_cantidad || 0) > 0) throw new Error('No se puede repartir un ítem con unidades pagadas')
  if ((item.cortesia_cantidad || 0) > 0) throw new Error('No se puede repartir un ítem con cortesía')
  if (item.reparto) throw new Error('Este ítem ya forma parte de un reparto. Deshazlo primero.')

  const srcDoc = await db.comandas.findOne(item.comanda_id).exec(true)
  const src = srcDoc.toJSON() as any
  // La cuenta de origen también puede quedarse con una parte (entonces recibe su línea «parte» como las demás); pero tiene que haber al
  // menos otra cuenta: repartir solo con la propia no divide nada.
  const destinos = [...new Set(destComandaIds)]
  if (!destinos.some(id => id !== item.comanda_id)) throw new Error('Elige al menos otra cuenta')

  const destDocs = await Promise.all(destinos.map(id => db.comandas.findOne(id).exec(true)))
  for (const d of destDocs) {
    const dest = d.toJSON() as any
    if (dest.mesa_id !== src.mesa_id) throw new Error('Una de las cuentas destino es de otra mesa')
    if (ESTADOS_CERRADOS.includes(dest.estado)) throw new Error(`La cuenta ${dest.subcomanda_nombre || dest.folio} ya está cerrada`)
  }

  const cant = Math.max(1, Math.min(cantidad ?? item.cantidad, item.cantidad))
  const valor = item.precio * cant
  const n = destinos.length
  const montos = calcularPartes(valor, n)
  const now = new Date().toISOString()

  // Si solo se reparten algunas unidades, esas pasan a una línea propia.
  const origenId = cant === item.cantidad ? item.id : await dividirItem(db, itemDoc, cant, {})

  const partes: Array<{ id: string; comanda_id: string }> = []
  for (let i = 0; i < n; i++) {
    const id = crypto.randomUUID()
    partes.push({ id, comanda_id: destinos[i] })
    await db.comanda_items.insert({
      id,
      comanda_id: destinos[i],
      item_id: item.item_id,
      nombre: `${item.nombre} · parte ${i + 1}/${n}`,
      precio: montos[i],
      cantidad: 1,
      modificadores: [],
      nota: null,
      es_bebida: item.es_bebida ?? null,
      estado: item.estado,
      pagado_cantidad: 0,
      cortesia_cantidad: 0,
      cortesia_motivo: null,
      anulado: false,
      reparto: JSON.stringify({ tipo: 'parte', origen: origenId, n, i: i + 1 } satisfies RepartoParte),
      created_at: now,
      updated_at: now,
      organization_id: orgId,
      _deleted: false,
      _modified: now,
    } as unknown as RxComandaItem)
  }

  const origenDoc = await db.comanda_items.findOne(origenId).exec(true)
  await origenDoc.update({
    $set: {
      precio: 0,
      reparto: JSON.stringify({ tipo: 'origen', precio: item.precio, cantidad: cant, partes } satisfies RepartoOrigen),
      updated_at: now,
      _modified: now,
    },
  } as any)

  return { origenId, partes, montos }
}

/** Revierte un reparto desde el ítem origen o cualquiera de sus partes. */
export async function deshacerRepartoItem(itemId: string) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.comanda_items.findOne(itemId).exec(true)
  const item = doc.toJSON() as RxComandaItem
  const meta = parseReparto(item)
  if (!meta) throw new Error('Este ítem no es parte de un reparto')

  const origenId = meta.tipo === 'origen' ? item.id : meta.origen
  const origenDoc = await db.comanda_items.findOne(origenId).exec(true)
  const origen = origenDoc.toJSON() as RxComandaItem
  const origenMeta = parseReparto(origen)
  if (origenMeta?.tipo !== 'origen') throw new Error('No se encontró el ítem original del reparto')

  const partesDocs = await Promise.all(origenMeta.partes.map(p => db.comanda_items.findOne(p.id).exec()))
  for (const pd of partesDocs) {
    if (!pd) continue
    const parte = pd.toJSON() as RxComandaItem
    if ((parte.pagado_cantidad || 0) > 0) throw new Error('Una de las partes ya fue cobrada: no se puede deshacer')
    const cd = await db.comandas.findOne(parte.comanda_id).exec()
    if (cd && ESTADOS_CERRADOS.includes((cd.toJSON() as any).estado)) {
      throw new Error('Una de las cuentas con parte del reparto ya está cerrada: no se puede deshacer')
    }
  }

  const now = new Date().toISOString()
  for (const pd of partesDocs) {
    if (pd) await pd.update({ $set: { _deleted: true, updated_at: now, _modified: now } } as any)
  }
  await origenDoc.update({ $set: { precio: origenMeta.precio, reparto: null, updated_at: now, _modified: now } } as any)

}

// Anula un ítem puntual ya confirmado/enviado a cocina (se acabó el insumo,
// error de cocina). Nunca se borra — se marca `anulado` con motivo
// obligatorio, igual que anularVentaMovimiento. Función dedicada (no vía
// updateRxComandaItem).
// Duplica un ítem como fila nueva de la misma comanda (para dividir unidades).
async function dividirItem(db: any, doc: any, cantidadNueva: number, extra: Partial<RxComandaItem>) {
  const item = doc.toJSON() as any
  const now = new Date().toISOString()
  const { _rev, _attachments, _meta, ...base } = item
  const nuevoId = crypto.randomUUID()
  await db.comanda_items.insert({
    ...base,
    ...extra,
    id: nuevoId,
    cantidad: cantidadNueva,
    updated_at: now,
    _deleted: false,
    _modified: now,
  } as RxComandaItem)
  await doc.update({ $set: { cantidad: item.cantidad - cantidadNueva, updated_at: now, _modified: now } } as any)
  return nuevoId
}

// Anula un ítem, o solo `cantidad` de sus unidades (las demás siguen vivas).
export async function anularComandaItem(itemId: string, motivo: string, usuarioId?: string, cantidad?: number) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.comanda_items.findOne(itemId).exec(true)
  const before = doc?.toJSON()
  const now = new Date().toISOString()
  const anulacion = { anulado: true, anulado_motivo: motivo, anulado_at: now, anulado_por: usuarioId }
  const cant = Math.max(1, Math.min(cantidad ?? before.cantidad, before.cantidad))
  let result
  if (cant < before.cantidad) {
    await dividirItem(db, doc, cant, anulacion)
    result = doc
  } else {
    result = await doc.update({ $set: { ...anulacion, updated_at: now, _modified: now } } as any)
  }
  return result
}

// Cortesía por cantidad y porcentaje (100 / 50 / 25...). 100% usa el mismo
// modelo de siempre (precio 0 + cortesia_cantidad). Un porcentaje menor
// rebaja el precio de esas unidades y deja el porcentaje en el motivo
// ("50% · motivo"); cortesia_cantidad queda en 0 para que ni el cálculo de
// totales ni el checkout de habitación lo descuenten por segunda vez.
export async function aplicarCortesiaItem(itemId: string, motivo: string, porcentaje: number, cantidad?: number) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.comanda_items.findOne(itemId).exec(true)
  const before = doc.toJSON() as any
  if ((before.pagado_cantidad || 0) > 0) throw new Error('El ítem ya tiene unidades pagadas')
  const pct = Math.max(1, Math.min(100, porcentaje))
  const cant = Math.max(1, Math.min(cantidad ?? before.cantidad, before.cantidad))
  const now = new Date().toISOString()
  const patch = pct === 100
    ? { precio: 0, cortesia_cantidad: cant, cortesia_motivo: motivo }
    : { precio: Math.round(before.precio * (1 - pct / 100) * 100) / 100, cortesia_cantidad: 0, cortesia_motivo: `${pct}% · ${motivo}` }
  if (cant < before.cantidad) {
    await dividirItem(db, doc, cant, patch)
  } else {
    await doc.update({ $set: { ...patch, updated_at: now, _modified: now } } as any)
  }
}

export async function updateRxMesa(id: string, patch: Partial<RxMesa>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.mesas.findOne(id).exec(true)
  const result = await doc.update({
    $set: {
      ...patch,
      _modified: new Date().toISOString()
    }
  } as any)
  return result
}

export async function createRxPiso(input: Omit<RxPiso, '_deleted' | '_modified'>) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  const created = await db.pisos.insert({
    ...input,
    organization_id: orgId,
    _deleted: false,
    _modified: now
  } as RxPiso)
  return created
}

export async function createRxReserva(input: Omit<RxReserva, '_deleted' | '_modified' | 'created_at' | 'updated_at'> & {
  created_at?: string
  updated_at?: string
}) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  const created = await db.reservas.insert({
    ...input,
    organization_id: orgId,
    created_at: input.created_at ?? now,
    updated_at: input.updated_at ?? now,
    _deleted: false,
    _modified: now
  } as RxReserva)
  return created
}

export async function updateRxReserva(id: string, patch: Partial<RxReserva>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.reservas.findOne(id).exec(true)
  const result = await doc.update({
    $set: {
      ...patch,
      updated_at: new Date().toISOString(),
      _modified: new Date().toISOString()
    }
  } as any)
  return result
}

export async function createRxAjusteIva(input: Omit<RxAjusteIva, '_deleted' | '_modified'>) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  const created = await db.ajustes_iva.insert({
    ...input,
    organization_id: orgId,
    _deleted: false,
    _modified: now
  } as RxAjusteIva)
  return created
}

export async function updateRxAjusteIva(id: string, patch: Partial<RxAjusteIva>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.ajustes_iva.findOne(id).exec(true)
  const result = await doc.update({
    $set: {
      ...patch,
      _modified: new Date().toISOString()
    }
  } as any)
  return result
}

// Nota: los usuarios ya no se crean/editan desde el cliente. Toda mutación pasa por
// la Edge Function `manage-users` (Supabase Auth + tabla usuarios) y llega aquí por pull.

export async function updateRxPiso(id: string, patch: Partial<RxPiso>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.pisos.findOne(id).exec(true)
  const result = await doc.update({
    $set: {
      ...patch,
      _modified: new Date().toISOString()
    }
  } as any)
  return result
}

export async function createRxHabitacionCuenta(input: Omit<RxHabitacionCuenta, '_deleted' | '_modified' | 'updated_at' | 'created_at'> & {
  created_at?: string
  updated_at?: string
}) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  const created = await db.habitacion_cuentas.insert({
    ...input,
    organization_id: orgId,
    created_at: input.created_at ?? now,
    updated_at: input.updated_at ?? now,
    _deleted: false,
    _modified: now
  } as RxHabitacionCuenta)
  return created
}

export async function updateRxHabitacionCuenta(id: string, patch: Partial<RxHabitacionCuenta>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.habitacion_cuentas.findOne(id).exec(true)
  const result = await doc.update({
    $set: {
      ...patch,
      updated_at: new Date().toISOString(),
      _modified: new Date().toISOString()
    }
  } as any)
  return result
}

export async function createRxPago(input: Omit<RxPago, '_deleted' | '_modified'>) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  // Si no se pasa metodo_pago, el cobro nace "pendiente de definir" (Mesas
  // ya no elige método al cerrar). Si sí se pasa (ej. split de cuenta que
  // aún fuerza 'efectivo'), queda como definido desde ya.
  const metodoDefinido = input.metodo_definido ?? (input.metodo_pago != null)
  const created = await db.pagos.insert({
    ...input,
    metodo_pago: input.metodo_pago ?? null,
    metodo_definido: metodoDefinido,
    anclado: input.anclado ?? false,
    anulado: input.anulado ?? false,
    monto_reembolsado: input.monto_reembolsado ?? 0,
    facturado: input.facturado ?? false,
    organization_id: orgId,
    _deleted: false,
    _modified: now
  } as RxPago)
  return created
}

export async function updateRxPago(id: string, patch: Partial<RxPago>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.pagos.findOne(id).exec(true)
  const result = await doc.update({
    $set: {
      ...patch,
      _modified: new Date().toISOString()
    }
  } as any)
  return result
}

// Borrado real (no anular) de un pago — SOLO dev mode. En producción un
// cobro nunca se elimina, se anula (ver updateRxPago con anulado=true) para
// conservar el rastro contable; esto es exclusivamente para limpiar
// transacciones de prueba durante desarrollo. doc.remove() marca
// _deleted=true, que sí se replica a Supabase (a diferencia de un remove
// masivo por colección — ver resetLocalDatabase más abajo, ese caso es
// distinto porque no queremos que se replique).
export async function deleteRxPago(id: string) {
  if (!import.meta.env.DEV) throw new Error('deleteRxPago solo está disponible en desarrollo')
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.pagos.findOne(id).exec(true)
  await doc.remove()
}

// Crea una venta junto con su primer movimiento: un 'ajuste' por el monto
// inicial, embebido directo en `movimientos`. Es el único punto de entrada
// para nacer una venta — nunca se inserta una venta sin al menos un
// movimiento, porque el monto total se deriva de los movimientos, no es un
// campo propio.
export async function createRxVenta(
  ventaInput: Omit<RxVenta, '_deleted' | '_modified' | 'created_at' | 'movimientos'> & { created_at?: string },
  montoInicial: number,
  movimientoExtra?: Partial<Omit<RxVentaMovimiento, 'id' | 'tipo' | 'monto'>>
) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = ventaInput.organization_id || getActiveOrgIdStrict()

  const primerMovimiento: RxVentaMovimiento = {
    id: crypto.randomUUID(),
    tipo: 'ajuste',
    monto: montoInicial,
    fecha: now,
    ...movimientoExtra,
  }

  const venta = await db.ventas.insert({
    ...ventaInput,
    movimientos: [primerMovimiento],
    created_at: ventaInput.created_at || now,
    organization_id: orgId,
    _deleted: false,
    _modified: now
  } as RxVenta)


  return venta
}

// Actualiza campos propios de la venta (no del historial) — documento de
// venta (factura, confirmación de reserva) y/o cliente asociado. Distinto
// de agregarVentaMovimiento: esto edita el documento directamente, no
// agrega un evento al historial (el cambio de cliente no es un movimiento
// de dinero, es una corrección de datos).
export async function updateRxVenta(id: string, patch: Partial<Pick<RxVenta, 'documento_url' | 'documento_nombre' | 'cliente_id' | 'cliente_nombre' | 'llegada' | 'salida'>>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.ventas.findOne(id).exec(true)
  const result = await doc.update({
    $set: {
      ...patch,
      _modified: new Date().toISOString()
    }
  } as any)
  return result
}

// Diagnóstico manual para el botón "Verificar sincronización" del Centro de
// Ventas: consulta Supabase directo (bypasea el estado interno de RxDB, que
// puede creer erróneamente que el push fue exitoso) y, si la fila no existe
// ahí, fuerza un reintento tocando `_modified` para que RxDB la vuelva a
// encolar en el próximo ciclo de push. Loguea cada paso porque el bug que
// motivó esto (una venta "atascada" en un solo dispositivo) no dejó ningún
// rastro en consola — sin log explícito, es indetectable para el usuario.
export async function verificarSyncVenta(ventaId: string): Promise<{ enSupabase: boolean; reintentado: boolean; error?: string }> {
  const db = await initVerticalRxDb()
  console.log(`[SyncCheck ventas] Verificando venta ${ventaId} contra Supabase...`)
  try {
    const { data, error } = await supabase.from('ventas').select('id').eq('id', ventaId).maybeSingle()
    if (error) {
      console.error(`[SyncCheck ventas] Error consultando Supabase:`, error.message, error.code)
      return { enSupabase: false, reintentado: false, error: error.message }
    }
    if (data) {
      console.log(`[SyncCheck ventas] Venta ${ventaId} SÍ existe en Supabase, está sincronizada.`)
      return { enSupabase: true, reintentado: false }
    }

    console.warn(`[SyncCheck ventas] Venta ${ventaId} NO existe en Supabase. Forzando reintento de push...`)
    const doc = await db.ventas.findOne(ventaId).exec(true)
    await doc.update({ $set: { _modified: new Date().toISOString() } } as any)
    console.log(`[SyncCheck ventas] Venta ${ventaId} re-encolada para push.`)
    return { enSupabase: false, reintentado: true }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error(`[SyncCheck ventas] Excepción verificando venta ${ventaId}:`, msg)
    return { enSupabase: false, reintentado: false, error: msg }
  }
}

// Agrega un movimiento al historial de una venta existente — pago,
// reembolso, ajuste (aumentar/disminuir el monto), o cambio de estado
// (anclar/facturar/anular). Nunca edita movimientos previos, solo agrega al
// array `movimientos` del documento (ver comentario en RxVenta sobre por
// qué el historial vive embebido en vez de en colección propia).
export async function agregarVentaMovimiento(
  input: { venta_id: string } & Omit<RxVentaMovimiento, 'id' | 'fecha'> & { fecha?: string }
) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.ventas.findOne(input.venta_id).exec(true)
  const before = doc?.toJSON()

  const movimiento: RxVentaMovimiento = {
    id: crypto.randomUUID(),
    tipo: input.tipo,
    monto: input.monto,
    metodo_pago: input.metodo_pago,
    tarjeta_red: input.tarjeta_red,
    transferencia_banco: input.transferencia_banco,
    transferencia_referencia: input.transferencia_referencia,
    motivo: input.motivo,
    numero_factura: input.numero_factura,
    pagos_asociados: input.pagos_asociados,
    comprobante_url: input.comprobante_url,
    sin_comprobante: input.sin_comprobante,
    fecha: input.fecha || new Date().toISOString(),
    usuario_id: input.usuario_id,
  }

  const result = await doc.update({
    $set: {
      movimientos: [...(before?.movimientos ?? []), movimiento],
      // 'marcar_credito' es de una sola vía: además de quedar en el
      // historial, actualiza el tipo de la venta para que el resto de la
      // UI (filtros, listados) la trate como crédito de ahí en adelante.
      ...(input.tipo === 'marcar_credito' ? { tipo: 'credito' as const } : {}),
      _modified: new Date().toISOString()
    }
  } as any)


  return result
}

// Anula un movimiento puntual del historial (se cargó un dato mal) sin
// borrarlo — única excepción al "nunca se edita, solo se agrega" del resto
// del modelo. El movimiento queda visible con su motivo de anulación, mismo
// espíritu que anular una venta completa: el registro nunca desaparece.
// Marca cobros (pagos y reembolsos) como incluidos en un cierre de turno. Reescribe el array de movimientos
// de cada venta con el `cierre_id`; el resto de cada movimiento queda intacto.
export async function marcarMovimientosCerrados(marcas: Array<{ ventaId: string; movimientoIds: string[] }>, cierreId: string) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const now = new Date().toISOString()
  for (const { ventaId, movimientoIds } of marcas) {
    const doc = await db.ventas.findOne(ventaId).exec()
    if (!doc) continue
    const ids = new Set(movimientoIds)
    const movimientos = (doc.toJSON().movimientos ?? []).map((m: any) => (ids.has(m.id) ? { ...m, cierre_id: cierreId } : m))
    await doc.update({ $set: { movimientos, _modified: now } } as any)
    // Comprueba que la marca quedó guardada: si no, el cierre siguiente volvería a contar estos cobros.
    const guardado = await db.ventas.findOne(ventaId).exec()
    const faltan = (guardado?.toJSON().movimientos ?? []).filter((m: any) => ids.has(m.id) && m.cierre_id !== cierreId)
    if (faltan.length > 0) throw new Error(`No se pudo marcar ${faltan.length} cobro(s) de la venta ${ventaId} como cerrados`)
  }
}

export async function anularVentaMovimiento(ventaId: string, movimientoId: string, motivo: string, usuarioId?: string) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.ventas.findOne(ventaId).exec(true)
  const before = doc?.toJSON()
  const now = new Date().toISOString()

  const movimientos = (before?.movimientos ?? []).map((m: any) =>
    m.id === movimientoId
      ? { ...m, anulado: true, anulado_motivo: motivo, anulado_at: now, anulado_por: usuarioId }
      : m
  )

  const result = await doc.update({
    $set: {
      movimientos,
      _modified: now
    }
  } as any)


  return result
}

// Adjunta, reemplaza o quita (comprobanteUrl=null) el comprobante de un
// movimiento ya existente — para cuando se olvidó subirlo al registrar el
// pago/ajuste/reembolso original, o hace falta cargarlo de nuevo. Igual que
// anularVentaMovimiento, es una excepción puntual al "solo agregar":
// únicamente toca comprobante_url, el resto del movimiento queda intacto.
// NOTA: hoy solo desvincula la URL guardada en RxDB — no borra el archivo
// del storage real (mockup con localStorage, ver src/lib/comprobantes.ts).
// Cuando haya un storage real, agregar aquí el borrado del objeto remoto.
export async function adjuntarComprobanteMovimiento(ventaId: string, movimientoId: string, comprobanteUrl: string | null) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.ventas.findOne(ventaId).exec(true)
  const before = doc?.toJSON()
  const now = new Date().toISOString()

  const movimientos = (before?.movimientos ?? []).map((m: any) =>
    m.id === movimientoId ? { ...m, comprobante_url: comprobanteUrl } : m
  )

  const result = await doc.update({
    $set: {
      movimientos,
      _modified: now
    }
  } as any)


  return result
}

// Marca (o desmarca) un pago como «no requiere comprobante» (tarjeta cobrada en caja). Como adjuntar un comprobante,
// solo toca ese campo del movimiento: el resto queda intacto.
export async function marcarSinComprobanteMovimiento(ventaId: string, movimientoId: string, sinComprobante: boolean) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.ventas.findOne(ventaId).exec(true)
  const before = doc?.toJSON()
  const movimientos = (before?.movimientos ?? []).map((m: any) =>
    m.id === movimientoId ? { ...m, sin_comprobante: sinComprobante } : m
  )
  return doc.update({ $set: { movimientos, _modified: new Date().toISOString() } } as any)
}

export async function createRxCategoria(input: Omit<RxCategoria, '_deleted' | '_modified'>) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  const created = await db.categorias.insert({
    ...input,
    orden: input.orden ?? 0,
    organization_id: orgId,
    _deleted: false,
    _modified: now
  } as RxCategoria)
  return created
}

export async function updateRxCategoria(id: string, patch: Partial<RxCategoria>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.categorias.findOne(id).exec(true)
  const result = await doc.update({
    $set: { ...patch, _modified: new Date().toISOString() }
  } as any)
  return result
}

export async function createRxMenuItem(input: Omit<RxMenuItem, '_deleted' | '_modified'>) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  const created = await db.menu_items.insert({
    ...input,
    organization_id: orgId,
    _deleted: false,
    _modified: now
  } as RxMenuItem)
  return created
}

export async function updateRxMenuItem(id: string, patch: Partial<RxMenuItem>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.menu_items.findOne(id).exec(true)
  const result = await doc.update({
    $set: { ...patch, _modified: new Date().toISOString() }
  } as any)
  return result
}

export async function createRxCliente(input: Omit<RxCliente, '_deleted' | '_modified' | 'created_at'> & { created_at?: string }) {
  const db = await initVerticalRxDb()
  const now = new Date().toISOString()
  const orgId = input.organization_id || getActiveOrgIdStrict()
  return db.clientes.insert({
    ...input,
    organization_id: orgId,
    created_at: input.created_at ?? now,
    _deleted: false,
    _modified: now
  } as RxCliente)
}

export async function updateRxCliente(id: string, patch: Partial<RxCliente>) {
  const db = await initVerticalRxDb()
  getActiveOrgIdStrict()
  const doc = await db.clientes.findOne(id).exec(true)
  return doc.update({
    $set: { ...patch, _modified: new Date().toISOString() }
  } as any)
}
