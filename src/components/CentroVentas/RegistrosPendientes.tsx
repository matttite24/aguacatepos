import { useEffect, useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { CreditCard, Receipt, Money, Paperclip, CheckCircle, CaretRight, ArrowsClockwise } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import {
  calcularPendientes, sumaMonto, masAntiguo, totalPendientes,
  type RegistroPendiente, type ResumenPendientes, type TipoPendiente,
} from '../../lib/registrosPendientes';
import { forceSyncAll } from '../../db/rxdb';
import { showToast } from '@/lib/toast';
import { FiltroChip } from '../Common/FiltroChip';
import { VentaVistaRapida } from './VentaVistaRapida';
import { abrirVentaRapida, useVentaRapida } from '../../lib/ventaRapida';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { VentaConMovimientos } from '../../hooks/useVentasConMovimientos';

const dinero = (n: number) => `$${n.toFixed(2)}`;

const SECCIONES: Array<{ tipo: TipoPendiente; titulo: string; corto: string; vacio: string; icono: typeof Money; pista: string }> = [
  { tipo: 'cobrar', titulo: 'Cobros pendientes', corto: 'Por cobrar', vacio: 'No hay cobros pendientes.', icono: Money, pista: 'Ventas directas con saldo por cobrar' },
  { tipo: 'credito', titulo: 'Ventas a crédito', corto: 'A crédito', vacio: 'No hay ventas a crédito por cobrar.', icono: CreditCard, pista: 'Créditos con saldo por cobrar' },
  { tipo: 'sinFactura', titulo: 'Ventas sin factura', corto: 'Sin factura', vacio: 'Todas las ventas están facturadas.', icono: Receipt, pista: 'Sin factura, o con factura que no cubre los últimos pagos' },
  { tipo: 'sinComprobante', titulo: 'Pagos sin comprobante', corto: 'Sin comprobante', vacio: 'Todos los pagos tienen comprobante.', icono: Paperclip, pista: 'Tarjeta, transferencia u otros sin archivo adjunto' },
];

/** Cuánto lleva pendiente: cuanto más antiguo, más se tiñe (una semana: aviso; un mes: urgente). */
const tonoAntiguedad = (dias: number) => dias >= 30 ? 'text-destructive' : dias >= 7 ? 'text-warning-foreground' : 'text-muted-foreground';
const haceCuanto = (dias: number) => dias === 0 ? 'hoy' : dias === 1 ? 'hace 1 día' : dias < 60 ? `hace ${dias} días` : `hace ${Math.floor(dias / 30)} meses`;

/** Lo que cuenta la fila de la lista: cuántos registros hay por revisar. */
export function usePendientes(items: VentaConMovimientos[]): ResumenPendientes {
  return useMemo(() => calcularPendientes(items), [items]);
}

/**
 * Pantalla de revisión: todo lo que sigue pendiente en las ventas (cobros, créditos, facturas y comprobantes), con la fecha desde la que
 * está así y lo más antiguo primero. Tocar un registro abre su venta para resolverlo.
 */
export function RegistrosPendientes({ resumen, ventas }: { resumen: ResumenPendientes; ventas: VentaConMovimientos[] }) {
  // Venta abierta en la vista rápida: en PC se pinta en el sidebar derecho global (como Mesas y Reservas); en móvil, sobre este panel.
  const esMovil = useIsMobile();
  const idGlobal = useVentaRapida();
  const [idMovil, setIdMovil] = useState<string | null>(null);
  const abiertaId = esMovil ? idMovil : idGlobal;
  const abrir = (id: string | null) => (esMovil ? setIdMovil(id) : abrirVentaRapida(id));
  const abiertaMovil = useMemo(() => (esMovil && idMovil ? ventas.find(v => v.venta.id === idMovil) ?? null : null), [ventas, esMovil, idMovil]);
  // Al salir de la pantalla se cierra el sidebar.
  useEffect(() => () => abrirVentaRapida(null), []);
  const [filtro, setFiltro] = useState<TipoPendiente | null>(null);
  const total = totalPendientes(resumen);
  const secciones = SECCIONES.filter(s => !filtro || s.tipo === filtro);

  // Antigüedad mínima: deja solo lo que lleva N días o más pendiente (las tarjetas y las listas se ajustan).
  const [minDias, setMinDias] = useState(0);
  // Actualizar: trae los últimos cambios del servidor (otro dispositivo pudo cobrar, facturar o adjuntar algo); la lista se recalcula sola.
  const [actualizando, setActualizando] = useState(false);
  const actualizar = async () => {
    if (actualizando) return;
    setActualizando(true);
    try { await forceSyncAll(); showToast.success('Registros actualizados'); }
    catch (e) { showToast.fallo('actualizar los registros', e); }
    finally { setActualizando(false); }
  };
  const filtrado = useMemo<ResumenPendientes>(() => {
    if (minDias === 0) return resumen;
    const f = (l: RegistroPendiente[]) => l.filter(r => r.dias >= minDias);
    const r = { ...resumen, cobrar: f(resumen.cobrar), credito: f(resumen.credito), sinFactura: f(resumen.sinFactura), sinComprobante: f(resumen.sinComprobante) };
    return { ...r, ventasAfectadas: new Set([...r.cobrar, ...r.credito, ...r.sinFactura, ...r.sinComprobante].map(x => x.item.venta.id)).size };
  }, [resumen, minDias]);
  return (
    <div className="flex-1 min-h-0 flex relative bg-background">
    <div className="flex-1 min-w-0 min-h-0 flex flex-col">
      {/* Misma altura que la barra de filtros de la lista: filtra por cuánto lleva pendiente cada registro. */}
      <header className="h-[63px] px-4 shrink-0 flex items-center gap-2 border-b border-border bg-card overflow-x-auto hide-scrollbar">
        <span className="t-etiqueta text-muted-foreground shrink-0 mr-1">Antigüedad</span>
        {[{ d: 0, l: 'Todos' }, { d: 7, l: '7+ días' }, { d: 30, l: '30+ días' }, { d: 90, l: '90+ días' }].map(o => (
          <FiltroChip key={o.d} activo={minDias === o.d} onClick={() => setMinDias(o.d)}>{o.l}</FiltroChip>
        ))}
        <button type="button" onClick={actualizar} disabled={actualizando} title="Actualizar" aria-label="Actualizar registros"
          className="ml-auto size-9 pointer-coarse:size-11 shrink-0 rounded-full border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground flex items-center justify-center cursor-pointer disabled:cursor-default transition-colors touch-manipulation">
          <ArrowsClockwise size={16} weight="bold" className={actualizando ? 'animate-spin' : undefined} />
        </button>
      </header>
      <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="max-w-3xl mx-auto p-5 flex flex-col gap-5">
        <p className="t-meta text-muted-foreground">
          {total === 0 ? 'No hay nada por revisar en las ventas.' : 'Revisado sobre todo el historial de ventas. Lo más antiguo va primero; toca un registro para verlo a la derecha.'}
        </p>

        {/* Resumen: una tarjeta por tipo; tocarla deja solo esa lista. */}
        <div className="grid grid-cols-2 gap-2.5">
          {SECCIONES.map(({ tipo, corto, icono: Icono, pista }) => {
            const lista = filtrado[tipo];
            const viejo = masAntiguo(lista);
            const activa = filtro === tipo;
            return (
              <button key={tipo} type="button" title={pista} aria-pressed={activa} onClick={() => setFiltro(f => (f === tipo ? null : tipo))}
                className={cn('flex flex-col gap-1 text-left rounded-2xl border p-3.5 transition-colors cursor-pointer touch-manipulation',
                  activa ? 'border-primary bg-primary/10' : 'border-border bg-card hover:bg-muted/60')}>
                <span className="flex items-center gap-1.5 t-etiqueta text-muted-foreground"><Icono size={14} weight="bold" /> {corto}</span>
                <span className="flex items-baseline justify-between gap-2">
                  <span className={cn('t-valor tabular-nums', lista.length === 0 ? 'text-muted-foreground' : 'text-foreground')}>{dinero(sumaMonto(lista))}</span>
                  <span className="t-dato text-muted-foreground whitespace-nowrap">{lista.length} {lista.length === 1 ? 'registro' : 'registros'}</span>
                </span>
                <span className={cn('t-meta truncate', viejo ? tonoAntiguedad(viejo.dias) : 'text-success-foreground')}>
                  {viejo ? `Desde ${dayjs(viejo.desde).format('DD MMM YYYY')} · ${haceCuanto(viejo.dias)}` : 'Al día'}
                </span>
              </button>
            );
          })}
        </div>

        {secciones.map(({ tipo, titulo, vacio }) => (
          <Seccion key={tipo} titulo={titulo} vacio={vacio} lista={filtrado[tipo]} abiertaId={abiertaId} onAbrir={abrir} />
        ))}
      </div>
      </div>
    </div>
    {abiertaMovil && (
      <aside className="absolute inset-0 z-20 min-h-0">
        <VentaVistaRapida key={abiertaMovil.venta.id} item={abiertaMovil} onClose={() => setIdMovil(null)} />
      </aside>
    )}
    </div>
  );
}

function Seccion({ titulo, vacio, lista, abiertaId, onAbrir }: { titulo: string; vacio: string; lista: RegistroPendiente[]; abiertaId: string | null; onAbrir: (id: string) => void }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="t-etiqueta text-muted-foreground">{titulo}{lista.length > 0 ? ` · ${lista.length}` : ''}</h3>
        {lista.length > 0 && <span className="t-dato tabular-nums text-foreground">{dinero(sumaMonto(lista))}</span>}
      </div>
      {lista.length === 0 ? (
        <p className="flex items-center gap-2 rounded-2xl border border-border bg-card px-4 py-3 t-meta text-success-foreground"><CheckCircle size={16} weight="bold" /> {vacio}</p>
      ) : (
        <ul className="flex flex-col rounded-2xl border border-border bg-card overflow-hidden">
          {lista.map(r => (
            <li key={r.clave} className="border-b border-border/50 last:border-b-0">
              <button type="button" onClick={() => onAbrir(r.item.venta.id)} aria-pressed={r.item.venta.id === abiertaId}
                className={cn('w-full min-h-14 grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 px-4 py-2.5 text-left transition-colors cursor-pointer touch-manipulation', r.item.venta.id === abiertaId ? 'bg-primary/10' : 'hover:bg-muted/60')}>
                <span className="min-w-0 flex flex-col">
                  <span className="t-fila text-foreground truncate">{r.cliente}</span>
                  <span className="t-meta text-muted-foreground truncate">{[r.referencia, r.detalle].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="flex flex-col items-end">
                  <span className="t-fila tabular-nums text-foreground">{dinero(r.monto)}</span>
                  <span className={cn('t-meta whitespace-nowrap', tonoAntiguedad(r.dias))}>{dayjs(r.desde).format('DD MMM YYYY')} · {haceCuanto(r.dias)}</span>
                </span>
                <CaretRight size={14} className="text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
