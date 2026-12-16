import dayjs from 'dayjs';
import { ArrowSquareOut, CurrencyDollar, Paperclip, Receipt } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ORIGEN_ICON, ORIGEN_LABEL } from '../Common/OrigenBadge';
import { ReservaHeader } from '../Mesas/Sidebar/ReservaHeader';
import { VentaResumenPanel } from './VentaResumenPanel';
import { recomendacionesDetalle, type Recomendacion } from './seguimientoAcciones';
import { limpiarReferencia } from '../../lib/nombreMesa';
import { useVentasConMovimientos, type VentaConMovimientos } from '../../hooks/useVentasConMovimientos';
import { abrirVentaRapida, useVentaRapida } from '../../lib/ventaRapida';

// Color del header = color del badge de origen (mesa verde, reserva restaurante naranja, reserva hotel violeta, habitación azul).
const TONO_ORIGEN: Record<VentaConMovimientos['venta']['origen'], 'primary' | 'reserva' | 'special' | 'info'> = {
  mesa: 'primary', reserva_restaurante: 'reserva', reserva_hotel: 'special', habitacion: 'info',
};

// Icono y color de cada acción, los mismos de los indicadores de la lista y de la barra de acciones de la venta (pago verde, comprobante azul, factura morado).
const ICONO_ACCION: Record<Recomendacion['tipo'], { icono: typeof Receipt; color: string }> = {
  cobro: { icono: CurrencyDollar, color: 'bg-success' },
  comprobante: { icono: Paperclip, color: 'bg-info' },
  factura: { icono: Receipt, color: 'bg-special' },
};

const dinero = (n: number) => `$${n.toFixed(2)}`;
const TIPO: Record<string, string> = {
  ajuste: 'Monto de la venta', pago: 'Pago', reembolso: 'Reembolso', retencion: 'Retención', anclar: 'Factura', facturar: 'Factura',
  anular: 'Venta anulada', marcar_credito: 'Marcada a crédito', comentario: 'Comentario',
};
const METODO: Record<string, string> = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', credito_agencia: 'Crédito de agencia', otros: 'Otros' };

/** Dirección de la venta en Centro de Ventas, para abrirla en otra pestaña a editar. */
export const urlEditarVenta = (ventaId: string) => `${window.location.origin}/v2/centro-ventas?venta=${encodeURIComponent(ventaId)}`;

/** Versión conectada para el sidebar derecho global (AppLayoutV2): lee la venta abierta y la busca en todo el historial. */
export function SidebarVentaRapida() {
  const id = useVentaRapida();
  const { items } = useVentasConMovimientos({ desde: null });
  const item = id ? items.find(v => v.venta.id === id) : null;
  if (!item) return null;
  return <VentaVistaRapida key={item.venta.id} item={item} onClose={() => abrirVentaRapida(null)} />;
}

/**
 * Vista de solo lectura de una venta, pensada para revisarla rápido sin salir de la lista: cifras, lo que falta, balance e historial.
 * Para modificar algo se abre la venta completa en una pestaña nueva.
 */
export function VentaVistaRapida({ item, onClose }: { item: VentaConMovimientos; onClose: () => void }) {
  const pendiente = recomendacionesDetalle(item);
  const movimientos = [...item.movimientos].reverse();
  const IconoOrigen = ORIGEN_ICON[item.venta.origen];
  return (
    <div className="h-full min-h-0 flex flex-col bg-card">
      {/* Mismo header que los sidebars de Mesas y Reservas. */}
      <ReservaHeader
        tono={TONO_ORIGEN[item.venta.origen]}
        badge={<IconoOrigen size={22} weight="bold" />}
        titulo={item.venta.cliente_nombre || 'Sin cliente'} tituloEsCliente
        subtitulo={[ORIGEN_LABEL[item.venta.origen], limpiarReferencia(item.venta.referencia)].filter(Boolean).join(' · ')}
        onClose={onClose}
      />

      <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4">
        <div className="grid grid-cols-3 gap-2">
          <Cifra etiqueta="Total" valor={dinero(item.montoTotal)} />
          <Cifra etiqueta="Cobrado" valor={dinero(item.totalPagado)} />
          <Cifra etiqueta="Saldo" valor={dinero(Math.max(0, item.saldo))} aviso={item.saldo > 0.01} />
        </div>

        {item.anulado ? (
          <p className="rounded-2xl bg-muted px-4 py-3 t-meta text-muted-foreground">Venta anulada{item.motivoAnulacion ? `: ${item.motivoAnulacion}` : ''}.</p>
        ) : pendiente.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <span className="t-etiqueta text-muted-foreground">Por resolver</span>
            {pendiente.map(p => {
              const { icono: Icono, color } = ICONO_ACCION[p.tipo];
              return (
                <p key={p.texto} className="rounded-2xl bg-warning-soft text-warning-foreground pl-2.5 pr-3.5 py-2 t-meta flex items-center gap-2.5">
                  <span aria-hidden="true" className={cn('size-7 rounded-full flex items-center justify-center shrink-0 text-white', color)}><Icono size={15} weight="bold" /></span>
                  {p.texto}
                </p>
              );
            })}
          </div>
        ) : (
          <p className="rounded-2xl bg-success-soft text-success-foreground px-4 py-3 t-meta">Esta venta está al día.</p>
        )}

        <VentaResumenPanel item={item} />

        <div className="flex flex-col gap-1.5">
          <span className="t-etiqueta text-muted-foreground">Historial · {movimientos.length}</span>
          <ul className="rounded-2xl border border-border bg-card overflow-hidden">
            {movimientos.map(m => (
              <li key={m.id} className={cn('px-3.5 py-2.5 border-b border-border/50 last:border-b-0 flex items-start gap-3', m.anulado && 'opacity-50')}>
                <div className="min-w-0 flex-1 flex flex-col">
                  <span className={cn('t-fila text-foreground', m.anulado && 'line-through')}>
                    {TIPO[m.tipo] ?? m.tipo}{m.metodo_pago ? ` · ${METODO[m.metodo_pago] ?? m.metodo_pago}` : ''}{m.numero_factura ? ` · ${m.numero_factura}` : ''}
                  </span>
                  <span className="t-meta text-muted-foreground">{dayjs(m.fecha).format('DD MMM YYYY · HH:mm')}</span>
                  {m.motivo && m.tipo !== 'ajuste' && <span className="t-meta text-secondary-foreground break-words">{m.motivo}</span>}
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  {m.monto != null && <span className="t-fila tabular-nums text-foreground">{dinero(m.monto)}</span>}
                  {m.comprobante_url && (
                    <a href={m.comprobante_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 t-meta text-info-foreground hover:underline">
                      <Paperclip size={12} weight="bold" /> Comprobante
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <footer className="p-4 border-t border-border bg-muted/40 shrink-0">
        <Button type="button" onClick={() => window.open(urlEditarVenta(item.venta.id), '_blank', 'noopener')} className="w-full h-12 font-bold gap-2">
          <ArrowSquareOut size={18} weight="bold" /> Editar en una pestaña nueva
        </Button>
      </footer>
    </div>
  );
}

function Cifra({ etiqueta, valor, aviso = false }: { etiqueta: string; valor: string; aviso?: boolean }) {
  return (
    <div className="rounded-2xl border border-border bg-card px-3 py-2 flex flex-col">
      <span className="t-etiqueta text-muted-foreground">{etiqueta}</span>
      <span className={cn('t-valor tabular-nums', aviso ? 'text-warning-foreground' : 'text-foreground')}>{valor}</span>
    </div>
  );
}
