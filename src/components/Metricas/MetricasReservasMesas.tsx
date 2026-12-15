import { useEffect, useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { BarChart, Bar, Cell, CartesianGrid, XAxis } from 'recharts';
import { CalendarCheck, Users, Coin, MapPin, HandCoins, ForkKnife } from '@phosphor-icons/react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { initVerticalRxDb } from '../../db/rxdb';
import { useDbEpoch } from '../../hooks/useDbEpoch';
import { useRxReservas } from '../../hooks/useRxReservas';
import { useTotalesReservas } from '../../hooks/useTotalesReservas';
import { useItemsReservas } from '../../hooks/useItemsReservas';
import { OrdenTopToggle, type OrdenTop } from '../Common/OrdenTop';
import { esParteRepartida, nombreBaseReparto } from '../../lib/reparto';
import { fechaLocal } from '../../lib/fechaLocal';
import { money, variacion } from '../../lib/metricasUtil';
import { Tarjeta, Detalle, Seccion, Barra } from './Tarjetas';
import { PageToolbar, toolbarChipClass } from '../Common/PageHeader';
import { cn } from '@/lib/utils';
import type { Reserva } from '../../db/database';

// Proyección de las reservas de mesas: lo que viene, no lo cobrado. Una reserva se asigna luego a una mesa y
// es esa mesa la que se cobra, así que aquí NO se cruza con ventas ni comandas cobradas: solo la agenda de reservas.

const HORIZONTES = [
  { dias: 1, label: 'Hoy' },
  { dias: 7, label: 'Próx. 7 días' },
  { dias: 14, label: 'Próx. 14 días' },
  { dias: 30, label: 'Próx. 30 días' },
] as const;

const personasChart = { personas: { label: 'Personas', color: 'var(--info)' } } satisfies ChartConfig;

type R = { id: string; nombre: string; fecha: string; hora: string; personas: number; zona_id?: string; mesa_id?: string; comanda_id?: string; estado: string; abono?: number };

const ETIQUETA_ESTADO: Record<string, string> = { pendiente: 'Pendiente', confirmada: 'Confirmada', completada: 'Completada', cancelada: 'Cancelada' };

function resumen(rs: R[]) {
  const vivas = rs.filter((r) => r.estado !== 'cancelada');
  const personas = vivas.reduce((a, r) => a + (Number(r.personas) || 0), 0);
  return {
    todas: rs.length,
    vivas: vivas.length,
    canceladas: rs.length - vivas.length,
    personas,
    grupo: vivas.length ? personas / vivas.length : 0,
    abonos: vivas.reduce((a, r) => a + (Number(r.abono) || 0), 0),
    sinMesa: vivas.filter((r) => !r.mesa_id && r.estado !== 'completada').length,
    pendientes: vivas.filter((r) => r.estado === 'pendiente').length,
    confirmadas: vivas.filter((r) => r.estado === 'confirmada').length,
    completadas: vivas.filter((r) => r.estado === 'completada').length,
  };
}

export function MetricasReservasMesas() {
  const { reservas } = useRxReservas();
  const dbEpoch = useDbEpoch();
  const [zonas, setZonas] = useState<Array<{ id: string; nombre: string }>>([]);
  const [dias, setDias] = useState<number>(7);

  useEffect(() => {
    let alive = true;
    let sub: { unsubscribe: () => void } | null = null;
    (async () => {
      const rxDb = await initVerticalRxDb();
      if (!alive) return;
      const orgId = localStorage.getItem('pos_active_org_id') || '';
      sub = rxDb.pisos.find({ selector: { organization_id: orgId, _deleted: { $ne: true } } }).$.subscribe((docs) => {
        if (alive) setZonas(docs.map((d) => d.toJSON() as { id: string; nombre: string }));
      });
    })().catch(() => {});
    return () => { alive = false; sub?.unsubscribe(); };
  }, [dbEpoch]);

  // Ventana futura [hoy, hoy+dias-1] y la ventana de la misma duración justo antes, para comparar.
  const { desde, hasta, desdeAnt, hastaAnt } = useMemo(() => {
    const hoy = dayjs().startOf('day');
    return {
      desde: fechaLocal(hoy.toDate()),
      hasta: fechaLocal(hoy.add(dias - 1, 'day').toDate()),
      desdeAnt: fechaLocal(hoy.subtract(dias, 'day').toDate()),
      hastaAnt: fechaLocal(hoy.subtract(1, 'day').toDate()),
    };
  }, [dias]);

  const rs = reservas as R[];
  const enVentana = useMemo(() => rs.filter((r) => r.fecha >= desde && r.fecha <= hasta), [rs, desde, hasta]);
  const enAnterior = useMemo(() => rs.filter((r) => r.fecha >= desdeAnt && r.fecha <= hastaAnt), [rs, desdeAnt, hastaAnt]);
  const act = useMemo(() => resumen(enVentana), [enVentana]);
  const ant = useMemo(() => resumen(enAnterior), [enAnterior]);
  const vivas = useMemo(() => enVentana.filter((r) => r.estado !== 'cancelada'), [enVentana]);

  // Consumo que los clientes ya dejaron pedido en la reserva (el pedido de la reserva, no lo cobrado).
  const totalesPedido = useTotalesReservas(vivas as unknown as Reserva[]);
  const pedidoTotal = useMemo(() => vivas.reduce((a, r) => a + (totalesPedido.get(r.id) || 0), 0), [vivas, totalesPedido]);
  const conPedido = useMemo(() => vivas.filter((r) => (totalesPedido.get(r.id) || 0) > 0).length, [vivas, totalesPedido]);

  // Productos reservados: lo que los clientes ya pidieron en sus reservas activas (sin anulados).
  const [ordenTop, setOrdenTop] = useState<OrdenTop>('unidades');
  const comandaIds = useMemo(() => vivas.map((r) => r.comanda_id).filter((x): x is string => !!x), [vivas]);
  const itemsReservados = useItemsReservas(comandaIds);
  const productos = useMemo(() => {
    const m = new Map<string, { nombre: string; cantidad: number; total: number; reservas: Set<string> }>();
    const reservaDeComanda = new Map(vivas.filter((r) => r.comanda_id).map((r) => [r.comanda_id as string, r.id]));
    itemsReservados.forEach((it) => {
      if (it.anulado || !reservaDeComanda.has(it.comanda_id)) return;
      // Una parte de un reparto de valor suma dinero al plato original, no unidades.
      const parte = esParteRepartida(it);
      const nombre = parte ? nombreBaseReparto(String(it.nombre)) : String(it.nombre);
      const p = m.get(nombre) ?? { nombre, cantidad: 0, total: 0, reservas: new Set<string>() };
      p.cantidad += parte ? 0 : Number(it.cantidad) || 0;
      p.total += (Number(it.precio) || 0) * (Number(it.cantidad) || 0);
      p.reservas.add(reservaDeComanda.get(it.comanda_id) as string);
      m.set(nombre, p);
    });
    return [...m.values()].sort((a, b) => ordenTop === 'monto' ? b.total - a.total || b.cantidad - a.cantidad : b.cantidad - a.cantidad || b.total - a.total);
  }, [itemsReservados, vivas, ordenTop]);
  const unidadesReservadas = productos.reduce((a, p) => a + p.cantidad, 0);
  const valorReservado = productos.reduce((a, p) => a + p.total, 0);

  const porDia = useMemo(() => {
    const m = new Map<string, { personas: number; reservas: number }>();
    for (let i = 0; i < dias; i++) m.set(fechaLocal(dayjs(desde).add(i, 'day').toDate()), { personas: 0, reservas: 0 });
    vivas.forEach((r) => { const d = m.get(r.fecha); if (d) { d.personas += Number(r.personas) || 0; d.reservas += 1; } });
    return [...m.entries()].map(([fecha, v]) => ({ fecha, etiqueta: dias > 10 ? dayjs(fecha).format('DD/MM') : dayjs(fecha).format('ddd DD'), ...v }));
  }, [vivas, dias, desde]);

  const porHora = useMemo(() => {
    const m = new Map<string, { personas: number; reservas: number }>();
    vivas.forEach((r) => {
      const h = `${String(r.hora || '').slice(0, 2)}:00`;
      const d = m.get(h) ?? { personas: 0, reservas: 0 };
      d.personas += Number(r.personas) || 0; d.reservas += 1; m.set(h, d);
    });
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([hora, v]) => ({ hora, ...v }));
  }, [vivas]);

  const zonaNombre = useMemo(() => new Map(zonas.map((z) => [z.id, z.nombre])), [zonas]);
  const porZona = useMemo(() => {
    const m = new Map<string, { nombre: string; personas: number; reservas: number }>();
    vivas.forEach((r) => {
      const nombre = (r.zona_id && zonaNombre.get(r.zona_id)) || 'Sin zona';
      const d = m.get(nombre) ?? { nombre, personas: 0, reservas: 0 };
      d.personas += Number(r.personas) || 0; d.reservas += 1; m.set(nombre, d);
    });
    return [...m.values()].sort((a, b) => b.personas - a.personas);
  }, [vivas, zonaNombre]);

  const proximas = useMemo(() => {
    const ahora = `${fechaLocal(new Date())} ${dayjs().format('HH:mm')}`;
    return vivas
      .filter((r) => r.estado !== 'completada' && `${r.fecha} ${String(r.hora || '').slice(0, 5)}` >= ahora)
      .slice(0, 8);
  }, [vivas]);

  const diaPico = porDia.reduce((best, d) => (d.personas > best.personas ? d : best), porDia[0] ?? { etiqueta: 'N/D', personas: 0, reservas: 0 });
  const horaPico = porHora.reduce((best, h) => (h.personas > best.personas ? h : best), porHora[0] ?? { hora: 'N/D', personas: 0, reservas: 0 });
  const totalPersonasZona = porZona.reduce((a, z) => a + z.personas, 0);
  const etiquetaVentana = dias === 1 ? 'hoy' : `los próximos ${dias} días`;
  const etiquetaPrevia = dias === 1 ? 'ayer' : `los ${dias} días anteriores`;
  const tasaCancel = act.todas > 0 ? (act.canceladas / act.todas) * 100 : 0;

  return (
    <>
      <PageToolbar>
        {HORIZONTES.map(({ dias: d, label }) => (
          <button key={d} type="button" onClick={() => setDias(d)} className={toolbarChipClass(dias === d)}>{label}</button>
        ))}
      </PageToolbar>
      <main className="flex-1 overflow-y-auto p-6 w-full flex flex-col gap-6">
        <Seccion titulo={`Reservas de ${etiquetaVentana}`}>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Tarjeta label="Reservas" description={`Activas, sin canceladas. Comparado con ${etiquetaPrevia}.`} value={String(act.vivas)} d={variacion(act.vivas, ant.vivas)} icon={<CalendarCheck size={20} weight="bold" />} />
            <Tarjeta label="Personas esperadas" description={`Grupo promedio: ${act.grupo.toFixed(1)} personas.`} value={String(act.personas)} d={variacion(act.personas, ant.personas)} icon={<Users size={20} weight="bold" />} />
            <Tarjeta label="Abonos recibidos" description="Anticipos de las reservas activas." value={money(act.abonos)} d={variacion(act.abonos, ant.abonos)} icon={<HandCoins size={20} weight="bold" />} />
            <Tarjeta label="Consumo pre-ordenado" description={`${conPedido} ${conPedido === 1 ? 'reserva con pedido' : 'reservas con pedido'} cargado.`} value={money(pedidoTotal)} icon={<ForkKnife size={20} weight="bold" />} />
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Detalle titulo="Estado" icon={<CalendarCheck size={18} weight="bold" />} filas={[
              { label: ETIQUETA_ESTADO.pendiente + 's (sin confirmar)', valor: String(act.pendientes) },
              { label: ETIQUETA_ESTADO.confirmada + 's', valor: String(act.confirmadas) },
              { label: ETIQUETA_ESTADO.completada + 's', valor: String(act.completadas) },
              { label: `Canceladas (${tasaCancel.toFixed(0)}%)`, valor: String(act.canceladas), d: variacion(act.canceladas, ant.canceladas), invertir: true },
            ]} />
            <Detalle titulo="Por asignar" icon={<MapPin size={18} weight="bold" />} filas={[
              { label: 'Reservas sin mesa', valor: String(act.sinMesa) },
              { label: 'Con mesa asignada', valor: String(Math.max(0, act.vivas - act.completadas - act.sinMesa)) },
            ]} />
            <Detalle titulo="Picos" icon={<Coin size={18} weight="bold" />} filas={[
              { label: 'Día más cargado', valor: diaPico.personas > 0 ? `${diaPico.etiqueta} · ${diaPico.personas} pers.` : '—' },
              { label: 'Hora más cargada', valor: horaPico.personas > 0 ? `${horaPico.hora} · ${horaPico.personas} pers.` : '—' },
            ]} />
          </div>

          {act.vivas === 0 ? (
            <p className="t-meta text-muted-foreground text-center py-12">Sin reservas para {etiquetaVentana}.</p>
          ) : (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {dias > 1 && (
                  <Card>
                    <CardHeader>
                      <h3 className="font-redonda t-titulo text-foreground">Personas esperadas por día</h3>
                      <p className="t-meta text-muted-foreground">Proyección de la agenda de reservas, sin cruzar con lo cobrado.</p>
                    </CardHeader>
                    <CardContent>
                      <ChartContainer config={personasChart} className="h-[230px] w-full">
                        <BarChart data={porDia}>
                          <CartesianGrid vertical={false} />
                          <XAxis dataKey="etiqueta" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" />
                          <ChartTooltip content={<ChartTooltipContent formatter={(value, _n, item) => (
                            <div className="flex w-full items-center justify-between gap-4">
                              <span className="text-muted-foreground">{(item?.payload as { reservas: number } | undefined)?.reservas ?? 0} reservas</span>
                              <span className="font-mono font-bold text-foreground tabular-nums">{value} pers.</span>
                            </div>
                          )} />} />
                          <Bar dataKey="personas" fill="var(--color-personas)" radius={4}>
                            {porDia.map((d) => <Cell key={d.fecha} fillOpacity={d.fecha === (diaPico as { fecha?: string }).fecha ? 1 : 0.45} />)}
                          </Bar>
                        </BarChart>
                      </ChartContainer>
                    </CardContent>
                  </Card>
                )}
                <Card className={cn(dias === 1 && 'lg:col-span-2')}>
                  <CardHeader>
                    <h3 className="font-redonda t-titulo text-foreground">Personas esperadas por hora</h3>
                    <p className="t-meta text-muted-foreground">Cuándo llega la gente: sirve para dimensionar cocina y servicio.</p>
                  </CardHeader>
                  <CardContent>
                    <ChartContainer config={personasChart} className="h-[230px] w-full">
                      <BarChart data={porHora}>
                        <CartesianGrid vertical={false} />
                        <XAxis dataKey="hora" tickLine={false} axisLine={false} tickMargin={8} />
                        <ChartTooltip content={<ChartTooltipContent formatter={(value, _n, item) => (
                          <div className="flex w-full items-center justify-between gap-4">
                            <span className="text-muted-foreground">{(item?.payload as { reservas: number } | undefined)?.reservas ?? 0} reservas</span>
                            <span className="font-mono font-bold text-foreground tabular-nums">{value} pers.</span>
                          </div>
                        )} />} />
                        <Bar dataKey="personas" fill="var(--color-personas)" radius={4}>
                          {porHora.map((h) => <Cell key={h.hora} fillOpacity={h.hora === horaPico.hora ? 1 : 0.45} />)}
                        </Bar>
                      </BarChart>
                    </ChartContainer>
                  </CardContent>
                </Card>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-6">
                <Card>
                  <CardHeader>
                    <h3 className="font-redonda t-titulo text-foreground">Por zona</h3>
                    <p className="t-meta text-muted-foreground">Dónde se concentran las reservas.</p>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-4">
                    {porZona.map((z, i) => (
                      <Barra key={z.nombre} n={i + 1} nombre={z.nombre} detalle={`${z.reservas} ${z.reservas === 1 ? 'reserva' : 'reservas'}`} valor={`${z.personas} pers.`} pct={totalPersonasZona > 0 ? (z.personas / totalPersonasZona) * 100 : 0} />
                    ))}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <h3 className="font-redonda t-titulo text-foreground">Productos reservados</h3>
                    <p className="t-meta text-muted-foreground">
                      {productos.length === 0 ? 'Ninguna reserva tiene pedido cargado todavía.' : `${unidadesReservadas} unidades de ${productos.length} ${productos.length === 1 ? 'producto' : 'productos'} en ${conPedido} ${conPedido === 1 ? 'reserva' : 'reservas'} · ${money(valorReservado)}`}
                    </p>
                    {productos.length > 0 && <OrdenTopToggle valor={ordenTop} onChange={setOrdenTop} className="mt-2 w-fit" />}
                  </CardHeader>
                  <CardContent className="flex flex-col gap-4">
                    {productos.slice(0, 10).map((p, i) => ordenTop === 'monto'
                      ? <Barra key={p.nombre} n={i + 1} nombre={p.nombre} detalle={`${p.cantidad} u. · ${p.reservas.size} ${p.reservas.size === 1 ? 'reserva' : 'reservas'}`} valor={money(p.total)} pct={valorReservado > 0 ? (p.total / valorReservado) * 100 : 0} />
                      : <Barra key={p.nombre} n={i + 1} nombre={p.nombre} detalle={`${money(p.total)} · ${p.reservas.size} ${p.reservas.size === 1 ? 'reserva' : 'reservas'}`} valor={`${p.cantidad} u.`} pct={unidadesReservadas > 0 ? (p.cantidad / unidadesReservadas) * 100 : 0} />)}
                    {productos.length > 10 && <p className="t-meta text-muted-foreground text-center">y {productos.length - 10} productos más</p>}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <h3 className="font-redonda t-titulo text-foreground">Próximas reservas</h3>
                    <p className="t-meta text-muted-foreground">Las que siguen en la agenda.</p>
                  </CardHeader>
                  <CardContent className="flex flex-col divide-y divide-border">
                    {proximas.length === 0 && <p className="t-meta text-muted-foreground py-6 text-center">No quedan reservas por llegar.</p>}
                    {proximas.map((r) => (
                      <div key={r.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                        <div className="min-w-0">
                          <p className="t-cuerpo-fuerte text-foreground truncate">{r.nombre}</p>
                          <p className="t-meta text-muted-foreground">{dayjs(r.fecha).format('ddd DD/MM')} · {String(r.hora || '').slice(0, 5)} · {ETIQUETA_ESTADO[r.estado] ?? r.estado}</p>
                        </div>
                        <div className="flex flex-col items-end shrink-0">
                          <span className="t-cuerpo-fuerte text-foreground">{r.personas} pers.</span>
                          <span className="t-meta text-muted-foreground">{r.mesa_id ? 'Con mesa' : 'Sin mesa'}</span>
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </Seccion>
      </main>
    </>
  );
}
