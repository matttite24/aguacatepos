import { useMemo, useState, type ReactNode } from 'react';
import dayjs from 'dayjs';
import { CheckCircle, WarningCircle, Warning, CaretDown } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { balanceVenta } from '../../lib/balanceVenta';
import { money } from '../../lib/metricasUtil';
import type { VentaConMovimientos } from '../../hooks/useVentasConMovimientos';

const METODO: Record<string, string> = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', credito_agencia: 'Crédito de agencia', otros: 'Otros' };
const EPS = 0.01;

type Tono = 'normal' | 'ok' | 'aviso' | 'error';
const TONO: Record<Tono, string> = { normal: 'text-foreground', ok: 'text-success-foreground', aviso: 'text-warning-foreground', error: 'text-destructive' };
const FONDO: Record<Tono, string> = { normal: '', ok: 'bg-success-soft', aviso: 'bg-warning-soft', error: 'bg-destructive-soft' };

interface Fila { concepto: ReactNode; monto: string; tono?: Tono; total?: boolean }

/** Tabla compacta de dos columnas (concepto y monto) con el Table del kit. */
function TablaCompacta({ filas, encabezado }: { filas: Fila[]; encabezado?: [string, string] }) {
  return (
    <div className="rounded-2xl border border-border bg-card overflow-hidden">
      <Table className="t-meta">
        {encabezado && (
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="h-8 px-3 t-etiqueta">{encabezado[0]}</TableHead>
              <TableHead className="h-8 px-3 t-etiqueta text-right w-36">{encabezado[1]}</TableHead>
            </TableRow>
          </TableHeader>
        )}
        <TableBody>
          {filas.map((f, i) => (
            <TableRow key={i} className={cn(FONDO[f.tono ?? 'normal'], f.total && !f.tono && 'bg-muted/40')}>
              <TableCell className={cn('px-3 py-1.5', f.total ? 't-cuerpo-fuerte text-foreground' : 't-cuerpo text-secondary-foreground')}>{f.concepto}</TableCell>
              <TableCell className={cn('px-3 py-1.5 text-right tabular-nums whitespace-nowrap', f.total ? 't-cuerpo-fuerte' : 't-cuerpo', TONO[f.tono ?? 'normal'])}>{f.monto}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Pestaña «Resumen» de la venta: balance compacto de monto, pagos, créditos y facturas para ver si todo cuadra. */
export function VentaResumenPanel({ item }: { item: VentaConMovimientos }) {
  const b = useMemo(() => balanceVenta(item), [item]);
  const [detalle, setDetalle] = useState(false);
  const errores = b.alertas.filter((a) => a.nivel === 'error').length;
  const tonoDif = (n: number): Tono => Math.abs(n) < EPS ? 'ok' : n > 0 ? 'aviso' : 'error';
  const dif = (n: number) => Math.abs(n) < EPS ? money(0) : n > 0 ? money(n) : `+${money(Math.abs(n))} de más`;
  const estado: Tono = b.anulada ? 'normal' : b.cuadra ? 'ok' : errores > 0 ? 'error' : 'aviso';

  const principal: Fila[] = [
    { concepto: 'Monto de la venta', monto: money(b.montoTotal), total: true },
    { concepto: 'Pagos recibidos', monto: money(b.pagosRecibidos) },
    { concepto: 'Créditos', monto: money(b.creditos) },
    ...(b.retenciones > 0 ? [{ concepto: 'Retenciones', monto: money(b.retenciones) }] : []),
    ...(b.reembolsos > 0 ? [{ concepto: 'Reembolsos', monto: money(b.reembolsos) }] : []),
    { concepto: 'Facturado', monto: money(b.facturado) },
    { concepto: 'Diferencia de cobro', monto: dif(b.diferenciaCobro), tono: tonoDif(b.diferenciaCobro), total: true },
    { concepto: 'Diferencia de facturación', monto: dif(b.diferenciaFactura), tono: tonoDif(b.diferenciaFactura), total: true },
  ];

  return (
    <div className="@container flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <div className={cn('flex items-center gap-1.5 t-cuerpo-fuerte', b.anulada ? 'text-muted-foreground' : TONO[estado])}>
          {b.anulada ? <Warning size={16} weight="fill" /> : b.cuadra ? <CheckCircle size={16} weight="fill" /> : <WarningCircle size={16} weight="fill" />}
          {b.anulada ? 'Venta anulada (balance informativo)' : b.cuadra ? 'Todo cuadra' : `${b.alertas.length} ${b.alertas.length === 1 ? 'diferencia por revisar' : 'diferencias por revisar'}`}
        </div>
        {!b.anulada && b.alertas.map((a) => (
          <p key={a.texto} className={cn('t-meta pl-5', a.nivel === 'error' ? 'text-destructive' : 'text-warning-foreground')}>{a.texto}</p>
        ))}
      </div>

      <TablaCompacta encabezado={['Balance', 'Monto']} filas={principal} />

      <Collapsible open={detalle} onOpenChange={setDetalle}>
        <CollapsibleTrigger className="flex items-center gap-1 t-meta text-muted-foreground hover:text-foreground cursor-pointer py-1">
          <CaretDown size={12} weight="bold" className={cn('transition-transform', detalle && 'rotate-180')} />
          {detalle ? 'Ocultar detalle' : 'Ver detalle de pagos y facturas'}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="grid grid-cols-1 @2xl:grid-cols-2 gap-2 pt-1">
            <TablaCompacta encabezado={['Pagos', 'Monto']} filas={b.pagosPorMetodo.length === 0
              ? [{ concepto: 'Sin pagos registrados', monto: money(0) }]
              : [...b.pagosPorMetodo.map((p) => ({ concepto: `${METODO[p.metodo] ?? p.metodo} (${p.cantidad})`, monto: money(p.total) })), { concepto: 'Total pagos', monto: money(b.totalPagado), total: true }]} />
            <TablaCompacta encabezado={['Facturas', 'Pagos vinculados']} filas={b.facturas.length === 0
              ? [{ concepto: 'Sin facturas registradas', monto: '—' }]
              : b.facturas.map((f) => ({
                concepto: <>{f.numero}<span className="t-meta text-muted-foreground ml-2">{dayjs(f.fecha).format('DD/MM/YY')}</span></>,
                monto: f.pagos === 0 ? '—' : money(f.monto),
              }))} />
          </div>
          <p className="t-meta text-muted-foreground leading-relaxed pt-2">
            La factura no guarda monto propio: se da por facturada la venta si hay una factura sin pagos posteriores a ella.
            {b.movimientosAnulados > 0 && ` ${b.movimientosAnulados} ${b.movimientosAnulados === 1 ? 'movimiento anulado no cuenta' : 'movimientos anulados no cuentan'}.`}
          </p>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
