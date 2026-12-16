import { useEffect, useState } from 'react';
import { ClipboardText, FileText, Check } from '@phosphor-icons/react';
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { ReservaHeader } from '../Mesas/Sidebar/ReservaHeader';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { initVerticalRxDb } from '../../db/rxdb';
import { esParteRepartida } from '../../lib/reparto';
import { imprimirReservasA4, type ReservaReporteA4 } from '../../lib/imprimirReporteA4';
import type { Reserva } from '../../db/database';

interface Props {
  opened: boolean;
  onClose: () => void;
  /** Día del reporte (YYYY-MM-DD). */
  fecha: string;
  /** Reservas de ese día, ya ordenadas por hora. */
  reservas: Reserva[];
  zonaNombre: (zonaId?: string | null) => string | undefined;
  mesaNombre: (mesaId?: string | null) => string | undefined;
  totalPorReserva?: Map<string, number>;
}

// Reporte A4 de las reservas de un día: se eligen cuáles entran y sale el diálogo de impresión (mismo flujo que el reporte de cocina).
export function ReporteReservasDrawer({ opened, onClose, fecha, reservas, zonaNombre, mesaNombre, totalPorReserva }: Props) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);

  // Al abrir (o cambiar de día) entran todas las reservas.
  useEffect(() => { if (opened) setSel(new Set(reservas.map((r) => r.id))); }, [opened, fecha]); // eslint-disable-line react-hooks/exhaustive-deps

  const fechaTexto = new Date(`${fecha}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
  const toggle = (id: string) => setSel((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const imprimir = async () => {
    const elegidas = reservas.filter((r) => sel.has(r.id));
    if (elegidas.length === 0) { showToast.warning('Ninguna reserva seleccionada'); return; }
    setLoading(true);
    try {
      const rxDb = await initVerticalRxDb();
      const datos: ReservaReporteA4[] = [];
      for (const r of elegidas) {
        let items: ReservaReporteA4['items'] = [];
        if (r.comanda_id) {
          const docs = await rxDb.comanda_items.find({ selector: { comanda_id: r.comanda_id, _deleted: { $ne: true } } }).exec();
          items = docs.map((d: any) => d.toJSON()).filter((it: any) => !it.anulado && !esParteRepartida(it));
        }
        datos.push({
          hora: r.hora, nombre: r.nombre, personas: r.personas,
          ubicacion: mesaNombre(r.mesa_id) ?? zonaNombre(r.zona_id),
          telefono: r.telefono || undefined, nota: r.nota || undefined,
          total: totalPorReserva?.get(r.id), items,
        });
      }
      imprimirReservasA4(fechaTexto, datos);
    } catch (e) {
      console.error(e);
      showToast.error('No se pudo generar el reporte');
    } finally {
      setLoading(false);
    }
  };

  const personas = reservas.filter((r) => sel.has(r.id)).reduce((s, r) => s + (r.personas || 0), 0);

  return (
    <Sheet open={opened} onOpenChange={(v: boolean) => !v && onClose()}>
      <SheetContent side="right" showCloseButton={false} className="data-[side=right]:w-full data-[side=right]:sm:max-w-[462px] p-0 flex flex-col gap-0 data-[side=right]:border-l-0">
        <SheetTitle className="sr-only">Reporte de reservas</SheetTitle>
        <SheetDescription className="sr-only">Selecciona las reservas del día que se imprimen en el reporte</SheetDescription>
        <ReservaHeader tono="primary" badge={<ClipboardText size={22} weight="bold" />} titulo="Reporte de reservas"
          subtitulo={sel.size > 0 ? `${sel.size} seleccionadas · ${personas} personas` : fechaTexto} onClose={onClose} />
        <div className="flex-1 overflow-y-auto">
          <div className="flex items-center justify-between px-4 py-2 border-y border-border bg-muted/40">
            <span className="t-etiqueta text-muted-foreground first-letter:uppercase">{fechaTexto} · {reservas.length}</span>
            <span className="flex items-center gap-1">
              <Button type="button" variant="ghost" size="sm" onClick={() => setSel(new Set(reservas.map((r) => r.id)))} className="h-6 px-2 t-dato">Todas</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setSel(new Set())} className="h-6 px-2 t-dato text-muted-foreground">Ninguna</Button>
            </span>
          </div>
          {reservas.length === 0 ? (
            <span className="block t-meta text-muted-foreground text-center py-8">No hay reservas este día.</span>
          ) : reservas.map((r) => {
            const marcada = sel.has(r.id);
            const detalle = [`${r.hora} · ${r.personas} personas`, mesaNombre(r.mesa_id) ?? zonaNombre(r.zona_id)].filter(Boolean).join(' · ');
            return (
              <button key={r.id} type="button" role="checkbox" aria-checked={marcada} onClick={() => toggle(r.id)}
                className={cn('w-full min-h-16 flex items-center gap-3 px-4 py-3 text-left cursor-pointer transition-colors border-b border-border/60', marcada && 'bg-primary/10')}>
                <span className={cn('size-7 rounded-full flex items-center justify-center shrink-0 border-2 transition-colors',
                  marcada ? 'bg-primary border-primary text-primary-foreground' : 'border-border text-transparent')}>
                  <Check size={16} weight="bold" />
                </span>
                <span className="flex flex-col gap-0.5 min-w-0">
                  <span className="t-fila text-foreground truncate">{r.nombre}</span>
                  <span className="t-meta text-muted-foreground truncate">{detalle}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="p-4 border-t border-border bg-muted/40 shrink-0">
          <Button type="button" disabled={loading || sel.size === 0} onClick={imprimir} className="w-full h-12 font-bold gap-1.5">
            <FileText size={18} weight="bold" /> {loading ? 'Generando…' : 'Hoja A4'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
