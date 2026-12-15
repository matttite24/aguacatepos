import { fechaLocal } from '../lib/fechaLocal';
import { esParteRepartida, nombreBaseReparto } from '../lib/reparto';
import { useCallback, useEffect, useMemo, useState } from'react';
import { BarChart, Bar, Cell, XAxis, CartesianGrid } from'recharts';
import { Coin, Receipt, Warning, Tag, CalendarBlank, ArrowsClockwise, Plus, X, ListBullets, ForkKnife, Bed, CalendarCheck } from'@phosphor-icons/react';
import dayjs from'dayjs';
import { initVerticalRxDb, forceSyncAll, pingSyncStatus } from'../db/rxdb';
import { useDbEpoch } from'../hooks/useDbEpoch';
import { useRxClientes } from'../hooks/useRxClientes';
import { Card, CardContent, CardHeader } from'@/components/ui/card';
import { FiltroLimpiarTodo, FiltroOpcion } from'../components/Common/FiltroChip';
import { Button } from'@/components/ui/button';
import { Badge } from'@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from'@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from'@/components/ui/popover';
import { Calendar as CalendarPicker } from'@/components/ui/calendar';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from'@/components/ui/chart';
import { cn } from'@/lib/utils';
import { PageFrame, PageHeader, PageContent, PageToolbar, headerIconButtonClass, toolbarChipClass } from'../components/Common/PageHeader';
import { OrdenTopToggle, type OrdenTop } from '../components/Common/OrdenTop';
import { MetricasHotel } from '../components/Hotel/MetricasHotel';
import { HeaderTabs, HeaderTab } from '../components/Common/PageHeader';
import { MetricasReservasMesas } from '../components/Metricas/MetricasReservasMesas';
import { GraficoEvolucion } from '../components/Metricas/GraficoEvolucion';
import { calcularVenta } from '../lib/ventaConMovimientos';
import { money, variacion } from '../lib/metricasUtil';

type DatesRange = [Date | null, Date | null];

type SalePoint = { fecha: string; monto: number; anterior?: number; fechaAnterior?: string };
type HourPoint = { hora: string; ordenes: number; ventas: number };
// Los ítems anulados no se operaron: no cuentan. Tampoco los de $0.00, que son
// los incluidos en un plan (no son venta). Excepción: el plato origen de un reparto de valor
// (queda a $0 pero sus unidades sí son consumo real).
const esItemSinValor = (item: any) => !!item.anulado || (!Number(item.precio || 0) && !item.reparto);

type TopItemPoint = { nombre: string; cantidad: number; total: number; margen?: number | null };
type CategoryPoint = { nombre: string; monto: number };
type WeekdayPoint = { dia: string; promedio: number; total: number };
// delta: variación en % (null = sin periodo anterior con qué comparar). malaSiSube: más es peor (anuladas).
type CardMetric = { label: string; description: string; value: string; delta: number | null; malaSiSube?: boolean; icon: React.ReactNode };

// Un solo acento (azul) para todo lo que se grafica; las tarjetas van neutras y
// el color semántico (verde/rojo) queda solo para subió/bajó.
const CHIP_TARJETA = 'bg-muted text-muted-foreground';

// Variación contra el periodo anterior: verde si mejora, rojo si empeora, neutro si no cambia o no hay base.
function BadgeVariacion({ delta, malaSiSube }: { delta: number | null; malaSiSube?: boolean }) {
  if (delta == null) return <Badge variant="secondary" className="w-fit t-dato bg-muted text-muted-foreground">Sin periodo anterior</Badge>;
  if (Math.abs(delta) < 0.05) return <Badge variant="secondary" className="w-fit t-dato bg-muted text-muted-foreground">Sin cambio</Badge>;
  const bueno = malaSiSube ? delta < 0 : delta > 0;
  return (
    <Badge variant="secondary" className={cn("w-fit t-dato", bueno ? "bg-success-soft text-success-foreground" : "bg-destructive-soft text-destructive")}>
      {delta > 0 ? '↑' : '↓'} {Math.abs(delta).toFixed(1)}%
    </Badge>
  );
}

// Posición en un ranking: el primero va en oscuro, el resto en neutro.
function RankBadge({ n }: { n: number }) {
  return (
    <span className={cn("shrink-0 h-6 min-w-8 px-2 rounded-full inline-flex items-center justify-center t-dato tabular-nums",
      n === 1 ? "bg-foreground text-background" : "bg-muted text-muted-foreground")}>
      #{n}
    </span>
  );
}

function startOfDay(date: Date) {
 const d = new Date(date);
 d.setHours(0, 0, 0, 0);
 return d;
}

function endOfDay(date: Date) {
 const d = new Date(date);
 d.setHours(23, 59, 59, 999);
 return d;
}

function shiftDays(date: Date, days: number) {
 const d = new Date(date);
 d.setDate(d.getDate() + days);
 return d;
}

function daysBetween(start: Date, end: Date) {
 const diff = Math.abs(end.getTime() - start.getTime());
 return Math.max(1, Math.ceil(diff / (1000 * 60 * 60 * 24)));
}

function getItemCost(item: any): number | null {
 const candidate = item?.costo ?? item?.costo_compra ?? item?.precio_costo ?? item?.costo_unitario ?? item?.coste;
 return typeof candidate ==='number'&& Number.isFinite(candidate) ? candidate : null;
}

const salesChartConfig = {
 monto: { label:'Ventas ($)', color:'var(--info)'},
 anterior: { label:'Periodo anterior ($)', color:'var(--muted-foreground)'},
} satisfies ChartConfig;

const ordersChartConfig = {
 ventas: { label:'Ventas ($)', color:'var(--info)'},
} satisfies ChartConfig;

const weekdayChartConfig = {
 promedio: { label:'Promedio $', color:'var(--info)'},
} satisfies ChartConfig;

export default function MetricasV2() {
  // Las secciones de Mesas son de PC: en celular se navega con la barra inferior.
  // Métricas de todo el sistema: Restaurante (comandas, RxDB) y Hotel (reservas, extras y ventas, desde Supabase).
  const [vista, setVista] = useState<'restaurante' | 'reservas' | 'hotel'>('restaurante');
 // Categorías elegidas para filtrar las métricas (vacío = todas).
 const [catFiltro, setCatFiltro] = useState<string[]>([]);
 const [catOpen, setCatOpen] = useState(false);
 const [compararAnterior, setCompararAnterior] = useState(true);
 const [periodo, setPeriodo] = useState<'hoy'|'7d'|'30d'|'mes'|'custom'>('7d');
 const [calendarOpen, setCalendarOpen] = useState(false);
 const [customRange, setCustomRange] = useState<DatesRange>([null, null]);
 const [syncing, setSyncing] = useState(false);

 const handleForceSync = async () => {
 setSyncing(true);
 try {
 await forceSyncAll();
 await pingSyncStatus();
 } finally {
 setTimeout(() => setSyncing(false), 800);
 }
 };

 const [comandas, setComandas] = useState<any[]>([]);
 const [ventas, setVentas] = useState<any[]>([]);
 const [comandaItems, setComandaItems] = useState<any[]>([]);
 const [menuItems, setMenuItems] = useState<any[]>([]);
 const [categorias, setCategorias] = useState<any[]>([]);
 const { clientes } = useRxClientes();

 const dbEpoch = useDbEpoch();

 useEffect(() => {
 let alive = true;
 const subs: Array<{ unsubscribe: () => void }> = [];

 (async () => {
 const rxDb = await initVerticalRxDb();
 if (!alive) return;
 const orgId = localStorage.getItem('pos_active_org_id') ||'';

 const watch = (collection: any, setter: (docs: any[]) => void) => {
 const sub = collection.find({ selector: { organization_id: orgId, _deleted: { $ne: true } } }).$.subscribe((docs: any[]) => {
 if (!alive) return;
 setter(docs.map((d) => d.toJSON()));
 });
 subs.push(sub);
 };

 // Comandas e ítems (lo pesado) solo hacen falta en la vista de Restaurante.
 if (vista === 'restaurante') {
 watch(rxDb.comandas, setComandas);
 watch(rxDb.comanda_items, setComandaItems);
 }
 watch(rxDb.ventas, setVentas);
 watch(rxDb.menu_items, setMenuItems);
 watch(rxDb.categorias, setCategorias);
 })().catch((err) => console.error('Error cargando RxDB en métricas V2:', err));

 return () => {
 alive = false;
 subs.forEach((sub) => sub.unsubscribe());
 };
 }, [dbEpoch, vista]);

 const datesLimit = useMemo(() => {
 const today = new Date();
 let inicio = startOfDay(today);
 let fin = endOfDay(today);

 if (periodo ==='hoy') {
 inicio = startOfDay(today);
 fin = endOfDay(today);
 } else if (periodo ==='7d') {
 inicio = startOfDay(shiftDays(today, -6));
 } else if (periodo ==='30d') {
 inicio = startOfDay(shiftDays(today, -29));
 } else if (periodo ==='mes') {
 inicio = startOfDay(new Date(today.getFullYear(), today.getMonth(), 1));
 } else if (periodo ==='custom'&& customRange[0]) {
 inicio = startOfDay(customRange[0]);
 fin = endOfDay(customRange[1] || customRange[0]);
 }

 return { inicio, fin };
 }, [periodo, customRange]);

 const previousLimit = useMemo(() => {
 // «Este mes» se compara con el mes anterior hasta el mismo día, no con los N días previos.
 if (periodo === 'mes') {
 const hoy = new Date();
 const inicioPrev = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
 const diasPrev = new Date(hoy.getFullYear(), hoy.getMonth(), 0).getDate();
 return { inicio: startOfDay(inicioPrev), fin: endOfDay(new Date(inicioPrev.getFullYear(), inicioPrev.getMonth(), Math.min(hoy.getDate(), diasPrev))) };
 }
 const span = daysBetween(datesLimit.inicio, datesLimit.fin);
 const prevFin = shiftDays(datesLimit.inicio, -1);
 const prevInicio = startOfDay(shiftDays(prevFin, -(span - 1)));
 return { inicio: prevInicio, fin: endOfDay(prevFin) };
 }, [datesLimit, periodo]);

 // Los cobros reales viven en ventas[].movimientos (tipo 'pago'), no en la
 // colección `pagos` — esa quedó obsoleta cuando Centro de Ventas v2
 // reemplazó el modelo de "pago único inmutable" por ventas con historial
 // de movimientos embebido (ver comentario en RxVentaMovimiento, db/rxdb.ts).
 // Se aplana aquí a la misma forma {comanda_id, monto, fecha} que el resto
 // de este archivo ya consume, para no reescribir cada cálculo de abajo.
 const pagosBase = useMemo(() => {
 const flat: Array<{ comanda_id: string; monto: number; fecha: string; created_at: string }> = [];
 ventas.forEach((v) => {
 // Las ventas de reservas de hotel se miden en la pestaña Hotel.
 if (!v.comanda_id || v.origen === 'reserva_hotel') return;
 const calc = calcularVenta(v);
 // Una venta anulada no es ingreso (misma regla que en Hotel).
 if (calc.anulado) return;
 calc.movimientos.forEach((m: any) => {
 if (m.anulado) return;
 // Los reembolsos restan, con la fecha en que se devolvió el dinero.
 const signo = m.tipo === 'pago' ? 1 : m.tipo === 'reembolso' ? -1 : 0;
 if (!signo) return;
 flat.push({ comanda_id: v.comanda_id, monto: signo * Number(m.monto || 0), fecha: m.fecha, created_at: m.fecha });
 });
 });
 return flat;
 }, [ventas]);

 // ── Filtro por categorías ────────────────────────────────────────────────
 // Los cobros no se reparten por producto, así que con el filtro activo las
 // ventas salen de los ítems de esas categorías (precio × cantidad) en las
 // comandas completadas, fechadas por la comanda. Sin filtro: cobros reales.
 const filtrando = catFiltro.length > 0;
 const categoriaDeItem = useMemo(() => {
 const m = new Map<string, string>();
 menuItems.forEach((it) => { if (it?.id && it?.categoria_id) m.set(it.id, it.categoria_id); });
 return m;
 }, [menuItems]);
 const catSet = useMemo(() => new Set(catFiltro), [catFiltro]);
 // ¿El ítem cuenta en las métricas? Ni los de valor $0 de un plan, ni los
 // de otras categorías cuando hay filtro.
 const itemCuenta = useCallback(
 (item: any) => !esItemSinValor(item) && (!filtrando || catSet.has(categoriaDeItem.get(item.item_id) || '')),
 [filtrando, catSet, categoriaDeItem]
 );
 const montoFiltrado = useMemo(() => {
 const m = new Map<string, number>();
 if (!filtrando) return m;
 comandaItems.forEach((item) => {
 if (esItemSinValor(item) || !catSet.has(categoriaDeItem.get(item.item_id) || '')) return;
 m.set(item.comanda_id, (m.get(item.comanda_id) || 0) + Number(item.precio || 0) * Number(item.cantidad || 0));
 });
 return m;
 }, [filtrando, comandaItems, catSet, categoriaDeItem]);
 const pagos = useMemo(() => {
 if (!filtrando) return pagosBase;
 const flat: Array<{ comanda_id: string; monto: number; fecha: string; created_at: string }> = [];
 comandas.forEach((c) => {
 if (c.estado !== 'cerrado' && c.estado !== 'facturado') return;
 const monto = montoFiltrado.get(c.id);
 if (monto) flat.push({ comanda_id: c.id, monto, fecha: c.created_at, created_at: c.created_at });
 });
 return flat;
 }, [filtrando, pagosBase, comandas, montoFiltrado]);

 const activeComandas = useMemo(() => comandas.filter((c) => {
 const fc = new Date(c.created_at);
 return fc >= datesLimit.inicio && fc <= datesLimit.fin;
 }), [comandas, datesLimit]);

 const previousComandas = useMemo(() => comandas.filter((c) => {
 const fc = new Date(c.created_at);
 return fc >= previousLimit.inicio && fc <= previousLimit.fin;
 }), [comandas, previousLimit]);

 const activeCompletadas = useMemo(() => activeComandas.filter((c) => (c.estado ==='cerrado'|| c.estado ==='facturado') && (!filtrando || montoFiltrado.has(c.id))), [activeComandas, filtrando, montoFiltrado]);
 const previousCompletadas = useMemo(() => previousComandas.filter((c) => (c.estado ==='cerrado'|| c.estado ==='facturado') && (!filtrando || montoFiltrado.has(c.id))), [previousComandas, filtrando, montoFiltrado]);

 // Con filtro de categoría, solo cuentan las anuladas que llevaban algo de esas categorías.
 const comandasConCategoria = useMemo(() => {
 const set = new Set<string>();
 if (!filtrando) return set;
 comandaItems.forEach((item) => { if (catSet.has(categoriaDeItem.get(item.item_id) || '')) set.add(item.comanda_id); });
 return set;
 }, [filtrando, comandaItems, catSet, categoriaDeItem]);
 const activeAnuladas = useMemo(() => activeComandas.filter((c) => c.estado ==='anulada' && (!filtrando || comandasConCategoria.has(c.id))), [activeComandas, filtrando, comandasConCategoria]);
 const previousAnuladas = useMemo(() => previousComandas.filter((c) => c.estado ==='anulada' && (!filtrando || comandasConCategoria.has(c.id))), [previousComandas, filtrando, comandasConCategoria]);

 // Suman directo de `pagos` (todos los movimientos de pago, con o sin
 // comanda_id) — no desde currentPaidMap/previousPaidMap, que agrupan por
 // comanda_id y por eso excluyen los pagos de checkout de habitación
 // consolidado (una venta ahí cierra varias comandas a la vez y no tiene
 // un comanda_id único que la represente).
 const ventasActuales = useMemo(() => {
 return pagos.reduce((sum, p) => {
 const paymentDate = new Date(p.fecha);
 return paymentDate >= datesLimit.inicio && paymentDate <= datesLimit.fin ? sum + Number(p.monto || 0) : sum;
 }, 0);
 }, [pagos, datesLimit]);
 const ventasAnteriores = useMemo(() => {
 return pagos.reduce((sum, p) => {
 const paymentDate = new Date(p.fecha);
 return paymentDate >= previousLimit.inicio && paymentDate <= previousLimit.fin ? sum + Number(p.monto || 0) : sum;
 }, 0);
 }, [pagos, previousLimit]);

 // Ticket promedio: lo cobrado entre las órdenes que recibieron un cobro en el periodo. Así numerador y denominador
 // usan la misma fecha (la del pago) y las órdenes a crédito aún sin cobrar no lo diluyen.
 const ordenesCobradas = useCallback((rango: { inicio: Date; fin: Date }) => {
 const porOrden = new Map<string, number>();
 pagos.forEach((p) => {
 const d = new Date(p.fecha);
 if (d >= rango.inicio && d <= rango.fin) porOrden.set(p.comanda_id, (porOrden.get(p.comanda_id) || 0) + Number(p.monto || 0));
 });
 return [...porOrden.values()].filter((v) => v > 0.005).length;
 }, [pagos]);
 const cobradasActual = useMemo(() => ordenesCobradas(datesLimit), [ordenesCobradas, datesLimit]);
 const cobradasAnterior = useMemo(() => ordenesCobradas(previousLimit), [ordenesCobradas, previousLimit]);
 const ticketActual = cobradasActual > 0 ? ventasActuales / cobradasActual : 0;
 const ticketAnterior = cobradasAnterior > 0 ? ventasAnteriores / cobradasAnterior : 0;

 // Ventas por hora del cobro (misma base que la evolución de ventas): dinero cobrado y órdenes cobradas en esa hora.
 const ventasPorHora = useMemo<HourPoint[]>(() => {
 const buckets = Array.from({ length: 24 }, () => ({ ordenes: new Set<string>(), ventas: 0 }));
 pagos.forEach((p) => {
 const d = new Date(p.fecha);
 if (d < datesLimit.inicio || d > datesLimit.fin) return;
 const b = buckets[d.getHours()];
 b.ventas += Number(p.monto || 0);
 b.ordenes.add(p.comanda_id);
 });
 return buckets.map((b, h) => ({ hora: `${String(h).padStart(2,'0')}:00`, ordenes: b.ordenes.size, ventas: b.ventas }));
 }, [pagos, datesLimit]);

 const topHoras = useMemo(() => [...ventasPorHora].sort((a, b) => b.ventas - a.ventas).slice(0, 5), [ventasPorHora]);

 const topProductos = useMemo<TopItemPoint[]>(() => {
 const counts = new Map<string, { qty: number; total: number; margin: number | null }>();
 const validIds = new Set(activeCompletadas.map((c) => c.id));

 const menuById = new Map<string, any>();
 menuItems.forEach((item) => menuById.set(item.id, item));

comandaItems.forEach((item) => {
 if (!validIds.has(item.comanda_id) || !itemCuenta(item)) return;
 // Una parte de un reparto de valor suma ingreso al plato original, no unidades:
 // las unidades ya cuentan en el ítem origen (que quedó a $0).
 const esParte = esParteRepartida(item);
 const nombre = esParte ? nombreBaseReparto(String(item.nombre)) : item.nombre;
 const current = counts.get(nombre) || { qty: 0, total: 0, margin: null as number | null };
 const total = Number(item.precio || 0) * Number(item.cantidad || 0);
 const cost = getItemCost(menuById.get(item.item_id));
 // El costo del plato ya se descontó en el ítem origen: la parte aporta su valor completo.
 const itemMargin = cost == null ? null : esParte ? total : (Number(item.precio || 0) - cost) * Number(item.cantidad || 0);
 counts.set(nombre, {
 qty: current.qty + (esParte ? 0 : Number(item.cantidad || 0)),
 total: current.total + total,
 margin: current.margin == null || itemMargin == null ? current.margin : current.margin + itemMargin,
 });
 });

 return Array.from(counts.entries())
 .map(([nombre, stat]) => ({ nombre, cantidad: stat.qty, total: stat.total, margen: stat.margin }))
 .sort((a, b) => b.cantidad - a.cantidad);
 }, [activeCompletadas, comandaItems, menuItems, itemCuenta]);

 const topCategorias = useMemo<CategoryPoint[]>(() => {
 const categoryMap = new Map<string, string>();
 const categoryNames = new Map<string, string>();
 menuItems.forEach((item) => {
 if (item?.id && item?.categoria_id) categoryMap.set(item.id, item.categoria_id);
 });
 categorias.forEach((cat) => {
 if (cat?.id && cat?.nombre) categoryNames.set(cat.id, cat.nombre);
 });

 const totals = new Map<string, number>();
 const validIds = new Set(activeCompletadas.map((c) => c.id));

 comandaItems.forEach((item) => {
 if (!validIds.has(item.comanda_id) || !itemCuenta(item)) return;
 const categoryId = categoryMap.get(item.item_id) ||'otros';
 const categoryName = categoryNames.get(categoryId) ||'Otros';
 const total = Number(item.precio || 0) * Number(item.cantidad || 0);
 totals.set(categoryName, (totals.get(categoryName) || 0) + total);
 });

 const sorted = Array.from(totals.entries())
 .map(([nombre, monto]) => ({ nombre, monto }))
 .sort((a, b) => b.monto - a.monto);

 // Lo que no entra en el top 9 se agrupa; no se mezcla con cobros sin productos (propinas, cargos, otros periodos).
 if (sorted.length <= 10) return sorted;
 const resto = sorted.slice(9).reduce((sum, item) => sum + item.monto, 0);
 return [...sorted.slice(0, 9), { nombre:'Otras categorías', monto: resto }];
 }, [activeCompletadas, comandaItems, categorias, menuItems, itemCuenta]);

 // Con un solo día en rango (periodo "Hoy" o un rango personalizado de un
 // día), agrupar por día deja un único punto y el área no se puede trazar.
 // En ese caso agrupamos por hora para tener una curva legible.
 const chartData = useMemo<SalePoint[]>(() => {
 const days = daysBetween(datesLimit.inicio, datesLimit.fin);
 const fechaDe = (p: { fecha?: string; created_at?: string }) => (p.fecha ? new Date(p.fecha) : new Date(p.created_at || Date.now()));
 const enRango = (d: Date, r: { inicio: Date; fin: Date }) => d >= r.inicio && d <= r.fin;

 // Cada punto lleva `anterior`: lo vendido en la misma posición del periodo
 // anterior (misma hora, o el día que corresponde en orden).
 if (days <= 1) {
 const actual = new Map<string, number>();
 const previo = new Map<string, number>();
 for (let h = 0; h < 24; h += 1) {
 const key = `${String(h).padStart(2,'0')}:00`;
 actual.set(key, 0);
 previo.set(key, 0);
 }
 pagos.forEach((p) => {
 const d = fechaDe(p);
 const key = `${String(d.getHours()).padStart(2,'0')}:00`;
 if (enRango(d, datesLimit)) actual.set(key, (actual.get(key) || 0) + Number(p.monto || 0));
 else if (enRango(d, previousLimit)) previo.set(key, (previo.get(key) || 0) + Number(p.monto || 0));
 });
 return Array.from(actual.entries()).map(([fecha, monto]) => ({ fecha, monto, anterior: previo.get(fecha) || 0 }));
 }

 const actual = new Map<string, number>();
 const previo = new Map<string, number>();
 for (let i = 0; i < days; i += 1) {
 actual.set(fechaLocal(shiftDays(datesLimit.inicio, i)), 0);
 previo.set(fechaLocal(shiftDays(previousLimit.inicio, i)), 0);
 }
 pagos.forEach((p) => {
 const d = fechaDe(p);
 const key = fechaLocal(d);
 if (enRango(d, datesLimit)) actual.set(key, (actual.get(key) || 0) + Number(p.monto || 0));
 else if (enRango(d, previousLimit)) previo.set(key, (previo.get(key) || 0) + Number(p.monto || 0));
 });
 const claveAnterior = Array.from(previo.keys());
 return Array.from(actual.entries()).map(([fecha, monto], i) => ({
 fecha,
 monto,
 anterior: previo.get(claveAnterior[i]) || 0,
 fechaAnterior: claveAnterior[i],
 }));
 }, [pagos, datesLimit, previousLimit]);

 const [ordenTop, setOrdenTop] = useState<OrdenTop>('monto');
 const ordenarTop = useCallback((a: TopItemPoint, b: TopItemPoint) => ordenTop === 'monto' ? b.total - a.total || b.cantidad - a.cantidad : b.cantidad - a.cantidad || b.total - a.total, [ordenTop]);
 const topOrdenado = useMemo(() => [...topProductos].sort(ordenarTop), [topProductos, ordenarTop]);
 const topProductsByQty = useMemo<TopItemPoint[]>(() => {
 const sorted = topOrdenado;
 if (sorted.length <= 10) return sorted;
 const resto = sorted.slice(9);
 return [...sorted.slice(0, 9), {
 nombre:'Otros productos',
 cantidad: resto.reduce((sum, item) => sum + item.cantidad, 0),
 total: resto.reduce((sum, item) => sum + item.total, 0),
 margen: null,
 }];
 }, [topOrdenado]);

 const [topCompletoOpen, setTopCompletoOpen] = useState(false);
 const sinProductos = ventasActuales - topProductos.reduce((sum, item) => sum + item.total, 0);

 // Promedio por día de la semana: lo cobrado ese día de la semana entre todas las veces que ese día cayó en el rango
 // (hasta hoy), incluidos los días sin ventas.
 const ventasPorDiaSemana = useMemo<WeekdayPoint[]>(() => {
 const totales = new Array(7).fill(0) as number[];
 pagos.forEach((p) => {
 const d = new Date(p.fecha);
 if (d < datesLimit.inicio || d > datesLimit.fin) return;
 totales[d.getDay()] += Number(p.monto || 0);
 });
 const ocurrencias = new Array(7).fill(0) as number[];
 const tope = Math.min(datesLimit.fin.getTime(), endOfDay(new Date()).getTime());
 for (let d = new Date(datesLimit.inicio); d.getTime() <= tope; d = shiftDays(d, 1)) ocurrencias[d.getDay()] += 1;
 const labels = ['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'];
 return [1, 2, 3, 4, 5, 6, 0].map((weekday, i) => ({
 dia: labels[i],
 promedio: totales[weekday] / Math.max(1, ocurrencias[weekday]),
 total: totales[weekday],
 }));
 }, [datesLimit, pagos]);

 const diaMasFuerte = useMemo(() => {
 const mejor = ventasPorDiaSemana.reduce((best, current) => (current.promedio > best.promedio ? current : best), ventasPorDiaSemana[0]);
 return mejor && mejor.promedio > 0 ? mejor : { dia:'N/D', promedio: 0, total: 0 };
 }, [ventasPorDiaSemana]);

 const clientesFidelizacion = useMemo(() => {
 const porCliente = new Map<string, { nombre: string; visitas: number; gasto: number }>();
 ventas.forEach((v) => {
 if (!v.comanda_id || v.origen === 'reserva_hotel' || !(v.cliente_id || v.cliente_nombre)) return;
 if (calcularVenta(v).anulado) return;
 let cobrado = 0;
 (v.movimientos || []).forEach((m: any) => {
 if (m.anulado || (m.tipo !== 'pago' && m.tipo !== 'reembolso')) return;
 const t = new Date(m.fecha);
 if (t >= datesLimit.inicio && t <= datesLimit.fin) cobrado += (m.tipo === 'pago' ? 1 : -1) * Number(m.monto || 0);
 });
 if (cobrado <= 0) return;
 // Sin id, el mismo nombre (sin importar mayúsculas ni espacios) es el mismo cliente.
 const clave = v.cliente_id ? `id:${v.cliente_id}` : `n:${String(v.cliente_nombre).trim().toLowerCase()}`;
 const actual = porCliente.get(clave) ?? { nombre: v.cliente_nombre || clientes.find((c: any) => c.id === v.cliente_id)?.nombre || 'Cliente', visitas: 0, gasto: 0 };
 actual.visitas += 1;
 actual.gasto += cobrado;
 porCliente.set(clave, actual);
 });
 return [...porCliente.entries()].map(([clave, c]) => ({ clave, ...c })).sort((x, y) => y.gasto - x.gasto);
 }, [ventas, clientes, datesLimit]);

 // Recurrentes: clientes con 2 o más ventas cobradas en el periodo.
 const clientesRecurrentes = clientesFidelizacion.filter((c) => c.visitas >= 2).length;
 const gastoPorCliente = clientesFidelizacion.length > 0 ? clientesFidelizacion.reduce((a, c) => a + c.gasto, 0) / clientesFidelizacion.length : 0;

 const baseMetricCards: CardMetric[] = [
 { label:'Ventas totales', description:'Cobrado en el periodo (sin anuladas, menos reembolsos).', value: money(ventasActuales), delta: variacion(ventasActuales, ventasAnteriores), icon: <Coin size={20} weight="fill"/> },
 { label:'Ticket promedio', description:'Cobrado por orden con cobro en el periodo.', value: money(ticketActual), delta: variacion(ticketActual, ticketAnterior), icon: <Tag size={20} weight="fill"/> },
 { label:'Órdenes completadas', description:'Órdenes cerradas o facturadas.', value: String(activeCompletadas.length), delta: variacion(activeCompletadas.length, previousCompletadas.length), icon: <Receipt size={20} weight="fill"/> },
 { label:'Órdenes anuladas', description:'Órdenes canceladas dentro del periodo.', value: String(activeAnuladas.length), delta: variacion(activeAnuladas.length, previousAnuladas.length), malaSiSube: true, icon: <Warning size={20} weight="fill"/> },
 ];

 const etiquetaPeriodo = periodo === 'hoy' ? 'Hoy' : periodo === '7d' ? 'Últimos 7 días' : periodo === '30d' ? 'Últimos 30 días' : periodo === 'mes' ? 'Este mes'
 : customRange[0] ? `${dayjs(customRange[0]).format('DD/MM')}${customRange[1] ? ` - ${dayjs(customRange[1]).format('DD/MM')}` : ''}` : 'Rango personalizado';
 const peakHour = topHoras[0]?.ventas > 0 ? topHoras[0].hora : 'N/D';
 const peakOrders = topHoras[0]?.ordenes || 0;
 const peakSales = topHoras[0]?.ventas || 0;

 const chipsPeriodo = (
 <>
 {([
 { value:'hoy', label:'Hoy'},
 { value:'7d', label:'7d'},
 { value:'30d', label:'30d'},
 { value:'mes', label:'Este Mes'},
 { value:'custom', label:'Personalizado'},
 ] as const).map(({ value, label }) => (
 <button
 key={value}
 type="button" onClick={() => { setPeriodo(value); if (value === 'custom') setCalendarOpen(true); }}
 className={toolbarChipClass(periodo === value)}
 >
 {label}
 </button>
 ))}

 {periodo ==='custom' && (
 <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
 <PopoverTrigger asChild>
 <button type="button" title="Cambiar rango de fechas"
 className="h-8 pointer-coarse:h-11 px-3 rounded-full bg-muted text-foreground t-dato border border-border inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap">
 <CalendarBlank size={14} />
 {customRange[0] ? `${dayjs(customRange[0]).format('DD/MM')}${customRange[1] ? ` - ${dayjs(customRange[1]).format('DD/MM')}` : ''}` : 'Elegir fechas'}
 </button>
 </PopoverTrigger>
 <PopoverContent className="w-auto p-0" align="start">
 <CalendarPicker
 mode="range"
 selected={customRange[0] ? { from: customRange[0], to: customRange[1] ?? undefined } : undefined}
 onSelect={(range) => {
 setCustomRange([range?.from ?? null, range?.to ?? null]);
 if (range?.from && range?.to) setCalendarOpen(false);
 }}
 />
 </PopoverContent>
 </Popover>
 )}

 </>
 );

 const tabsVista = (
 <HeaderTabs label="Origen de las métricas">
 <HeaderTab activa={vista === 'restaurante'} icono={ForkKnife} onClick={() => setVista('restaurante')}>Restaurante</HeaderTab>
 <HeaderTab activa={vista === 'reservas'} icono={CalendarCheck} onClick={() => setVista('reservas')}>Reservas de mesas</HeaderTab>
 <HeaderTab activa={vista === 'hotel'} icono={Bed} onClick={() => setVista('hotel')}>Hotel</HeaderTab>
 </HeaderTabs>
 );

 if (vista === 'reservas') {
 return (
 <PageFrame>
 <PageHeader title="Métricas" tabs={tabsVista} subtitle="Reservas de mesas · proyección" />
 <PageContent>
 <MetricasReservasMesas />
 </PageContent>
 </PageFrame>
 );
 }

 if (vista === 'hotel') {
 return (
 <PageFrame>
 <PageHeader title="Métricas" tabs={tabsVista} subtitle={`Hotel · ${etiquetaPeriodo}`} />
 <PageContent>
 <PageToolbar>{chipsPeriodo}</PageToolbar>
 <MetricasHotel inicio={datesLimit.inicio} fin={datesLimit.fin} inicioAnterior={previousLimit.inicio} finAnterior={previousLimit.fin} menuItems={menuItems} categorias={categorias} ventas={ventas} />
 </PageContent>
 </PageFrame>
 );
 }

 return (
 <PageFrame>
 <PageHeader
 title="Métricas"
 tabs={tabsVista}
 subtitle={`${etiquetaPeriodo}${filtrando ? ` · ${catFiltro.length} ${catFiltro.length === 1 ? 'categoría' : 'categorías'}` : ''}`}
 actions={
 <button type="button" title="Recargar datos" aria-label="Recargar datos" onClick={handleForceSync} disabled={syncing}
 className={cn(headerIconButtonClass, 'disabled:opacity-60')}>
 <ArrowsClockwise size={18} weight="bold" className={syncing ? 'animate-spin' : ''}/>
 </button>
 }
 />

 <PageContent>
 {/* Periodo y categorías en una sola fila */}
 <PageToolbar>
 {chipsPeriodo}

 {categorias.length > 0 && (
 <>
 <div className="w-px h-6 bg-border shrink-0" />
 <Popover open={catOpen} onOpenChange={setCatOpen}>
 <PopoverTrigger asChild>
 <button type="button"
 className="h-8 pointer-coarse:h-11 px-3 rounded-full border border-dashed border-border t-dato text-muted-foreground hover:text-foreground hover:border-foreground/40 flex items-center gap-1.5 cursor-pointer transition-colors shrink-0 whitespace-nowrap">
 <Plus size={13} weight="bold" /> Categoría
 </button>
 </PopoverTrigger>
 <PopoverContent align="start" className="w-60 p-1.5 flex flex-col gap-0.5 max-h-80 overflow-y-auto">
 {categorias.map((cat: any) => {
 const on = catFiltro.includes(cat.id);
 return (
 <FiltroOpcion key={cat.id} activo={on}
 onClick={() => setCatFiltro(prev => on ? prev.filter(x => x !== cat.id) : [...prev, cat.id])}>
 <span className="truncate">{cat.nombre}</span>
 </FiltroOpcion>
 );
 })}
 </PopoverContent>
 </Popover>
 {catFiltro.map((id) => {
 const cat = categorias.find((c: any) => c.id === id);
 if (!cat) return null;
 return (
 <span key={id} className="h-8 pointer-coarse:h-11 pl-3 pr-1.5 rounded-full bg-muted t-dato text-foreground inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
 {cat.nombre}
 <button type="button" aria-label={`Quitar ${cat.nombre}`} onClick={() => setCatFiltro(prev => prev.filter(x => x !== id))}
 className="size-6 pointer-coarse:size-9 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-background cursor-pointer">
 <X size={11} weight="bold" />
 </button>
 </span>
 );
 })}
 {filtrando && (
 <FiltroLimpiarTodo onClick={() => setCatFiltro([])} />
 )}
 </>
 )}
 </PageToolbar>

 {/* Content */}
 <main className="flex-1 overflow-y-auto p-6 w-full flex flex-col gap-6">
 {/* Metric Cards */}
 <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
 {baseMetricCards.map((card) => (
 <Card key={card.label}>
 <CardContent className="flex flex-col justify-between gap-3">
 <div className="flex items-start justify-between">
 <div className="flex flex-col gap-1 min-w-0">
 <span className="font-redonda t-cifra text-foreground">{card.value}</span>
 <span className="t-etiqueta text-muted-foreground">{card.label}</span>
 <span className="t-meta text-muted-foreground leading-snug">{card.description}</span>
 </div>
 <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center shrink-0",
 CHIP_TARJETA)}>
 {card.icon}
 </div>
 </div>

 <BadgeVariacion delta={card.delta} malaSiSube={card.malaSiSube} />
 </CardContent>
 </Card>
 ))}
 </div>

 {/* Evolución de ventas. Envuelta en un div: un Card como hijo directo del <main> (flex-col) colapsa en Chromium. */}
 <div>
 <GraficoEvolucion
 titulo="Evolución de ventas"
 descripcion="Cobrado dentro del periodo seleccionado, por fecha de pago."
 data={chartData}
 config={salesChartConfig}
 comparar={compararAnterior}
 onToggleComparar={() => setCompararAnterior(v => !v)}
 vacio={ventasActuales === 0 ? 'Sin ventas registradas en el periodo.' : null}
 />
 </div>

 <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
 {/* Ventas por hora */}
 <Card>
 <CardHeader>
 <h3 className="font-redonda t-titulo text-foreground">Ventas por hora y horas pico</h3>
 <p className="t-meta text-muted-foreground">Dinero cobrado en cada hora; la franja que más cobra marca la hora pico.</p>
 </CardHeader>
 <CardContent className="flex flex-col gap-3">
 <ChartContainer config={ordersChartConfig} className="h-[230px] w-full">
 <BarChart data={ventasPorHora}>
 <CartesianGrid vertical={false} />
 <XAxis dataKey="hora" tickLine={false} axisLine={false} tickMargin={8} interval={2} />
 <ChartTooltip content={<ChartTooltipContent formatter={(value, _n, item) => (
 <div className="flex w-full items-center justify-between gap-4">
 <span className="text-muted-foreground">{(item?.payload as HourPoint | undefined)?.ordenes ?? 0} órdenes</span>
 <span className="font-mono font-bold text-foreground tabular-nums">{money(Number(value))}</span>
 </div>
 )} />} />
 <Bar dataKey="ventas" fill="var(--color-ventas)" radius={4}>
 {ventasPorHora.map((d: any) => <Cell key={d.hora} fillOpacity={d.hora === peakHour ? 1 : 0.4} />)}
 </Bar>
 </BarChart>
 </ChartContainer>
 <div className="flex items-center justify-between">
 <span className="t-cuerpo-fuerte text-foreground">Hora pico: {peakHour}</span>
 <span className="t-cuerpo text-muted-foreground">{peakOrders} órdenes, {money(peakSales)}</span>
 </div>
 </CardContent>
 </Card>

 {/* Rentabilidad por día */}
 <Card>
 <CardHeader>
 <h3 className="font-redonda t-titulo text-foreground">Ventas promedio por día de semana</h3>
 <p className="t-meta text-muted-foreground">Lo cobrado en promedio cada día de la semana (cuenta también los días sin ventas).</p>
 </CardHeader>
 <CardContent className="flex flex-col gap-3">
 <ChartContainer config={weekdayChartConfig} className="h-[230px] w-full">
 <BarChart data={ventasPorDiaSemana}>
 <CartesianGrid vertical={false} />
 <XAxis dataKey="dia" tickLine={false} axisLine={false} tickMargin={8} />
 <ChartTooltip content={<ChartTooltipContent formatter={(value) => money(Number(value))} />} />
 <Bar dataKey="promedio" fill="var(--color-promedio)" radius={4}>
 {ventasPorDiaSemana.map((d: any) => <Cell key={d.dia} fillOpacity={d.dia === diaMasFuerte.dia ? 1 : 0.4} />)}
 </Bar>
 </BarChart>
 </ChartContainer>
 <p className="t-cuerpo-fuerte text-foreground text-center">
 Día más fuerte: {diaMasFuerte.dia} - {money(diaMasFuerte.promedio)}
 </p>
 </CardContent>
 </Card>
 </div>

 <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
 {/* Top productos */}
 <Card>
 <CardHeader className="relative">
 <Button variant="outline" size="sm" onClick={() => setTopCompletoOpen(true)} className="absolute top-4 right-4">
 <ListBullets size={16} weight="bold" />
 Ver todo ({topProductos.length})
 </Button>
 <h3 className="font-redonda t-titulo text-foreground pr-28">Top productos vendidos</h3>
 <p className="t-meta text-muted-foreground">{ordenTop === 'monto' ? 'Productos que más dinero dejan.' : 'Productos con mayor volumen de venta por unidades.'}</p>
 <OrdenTopToggle valor={ordenTop} onChange={setOrdenTop} className="mt-2 w-fit" />
 </CardHeader>
 <CardContent className="flex flex-col gap-4">
 {topProductsByQty.map((item, index) => {
 const pct = ventasActuales > 0 ? (item.total / ventasActuales) * 100 : 0;
 const unidadesTotal = topProductos.reduce((a, x) => a + x.cantidad, 0);
 const pctUnidades = unidadesTotal > 0 ? (item.cantidad / unidadesTotal) * 100 : 0;
 const porMonto = ordenTop === 'monto';
 return (
 <div key={item.nombre}>
 <div className="flex items-start justify-between gap-3 mb-1.5">
 <div className="flex items-center gap-2.5 min-w-0 flex-1">
 <RankBadge n={index + 1} />
 <div className="min-w-0 flex-1">
 <p className="t-cuerpo-fuerte text-foreground truncate">{item.nombre}</p>
 <p className="t-meta text-muted-foreground">{porMonto ? `${item.cantidad} unidades` : money(item.total)}{item.margen != null && ` · margen ${money(item.margen)}`}</p>
 </div>
 </div>
 <div className="flex flex-col items-end shrink-0">
 <span className="t-cuerpo-fuerte text-foreground">{porMonto ? money(item.total) : `${item.cantidad} u.`}</span>
 <span className="t-meta text-muted-foreground">{(porMonto ? pct : pctUnidades).toFixed(0)}% {porMonto ? 'de ventas' : 'de unidades'}</span>
 </div>
 </div>
 <div className="h-2 rounded-full bg-muted overflow-hidden">
 <div className={cn("h-full rounded-full", index === 0 ?"bg-info":"bg-info/50")} style={{ width:`${Math.min(100, porMonto ? pct : pctUnidades)}%`}} />
 </div>
 </div>
 );
 })}
 </CardContent>
 </Card>

 <Dialog open={topCompletoOpen} onOpenChange={setTopCompletoOpen}>
 <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
 <DialogHeader>
 <DialogTitle>Todos los productos vendidos</DialogTitle>
 <DialogDescription>Ordenados por {ordenTop === 'monto' ? 'monto' : 'unidades'} en el periodo seleccionado.</DialogDescription>
 </DialogHeader>
 <div className="flex flex-col gap-3">
 {topOrdenado.map((item, index) => {
 const pct = ventasActuales > 0 ? (item.total / ventasActuales) * 100 : 0;
 return (
 <div key={item.nombre} className="flex items-center justify-between gap-3">
 <div className="flex items-center gap-2.5 min-w-0 flex-1">
 <RankBadge n={index + 1} />
 <div className="min-w-0 flex-1">
 <p className="t-cuerpo-fuerte text-foreground truncate">{item.nombre}</p>
 <p className="t-meta text-muted-foreground">{item.cantidad} unidades{item.margen != null && ` · margen ${money(item.margen)}`}</p>
 </div>
 </div>
 <div className="flex flex-col items-end shrink-0">
 <span className="t-cuerpo-fuerte text-foreground">{money(item.total)}</span>
 <span className="t-meta text-muted-foreground">{pct.toFixed(1)}% de ventas</span>
 </div>
 </div>
 );
 })}
 {sinProductos > 0.005 && (
 <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
 <div className="min-w-0 flex-1">
 <p className="t-cuerpo-fuerte text-foreground">Cobros sin productos asociados</p>
 <p className="t-meta text-muted-foreground">Diferencia entre lo cobrado y lo facturado en productos (propinas, cargos, ajustes, cobros de otro periodo).</p>
 </div>
 <div className="flex flex-col items-end shrink-0">
 <span className="t-cuerpo-fuerte text-foreground">{money(sinProductos)}</span>
 <span className="t-meta text-muted-foreground">{ventasActuales > 0 ? ((sinProductos / ventasActuales) * 100).toFixed(1) : '0.0'}% de ventas</span>
 </div>
 </div>
 )}
 </div>
 </DialogContent>
 </Dialog>

 {/* Top categorías */}
 <Card>
 <CardHeader>
 <h3 className="font-redonda t-titulo text-foreground">Top categorías</h3>
 <p className="t-meta text-muted-foreground">Distribución de facturación por categoría de producto.</p>
 </CardHeader>
 <CardContent className="flex flex-col gap-4">
 {topCategorias.map((c, i) => {
 const pct = ventasActuales > 0 ? (c.monto / ventasActuales) * 100 : 0;
 return (
 <div key={c.nombre}>
 <div className="flex items-start justify-between gap-3 mb-1.5">
 <div className="flex items-center gap-2.5 min-w-0 flex-1">
 <RankBadge n={i + 1} />
 <div className="min-w-0 flex-1">
 <p className="t-cuerpo-fuerte text-foreground truncate">{c.nombre}</p>
 <p className="t-meta text-muted-foreground">{pct.toFixed(0)}% de ventas</p>
 </div>
 </div>
 <span className="t-cuerpo-fuerte text-foreground shrink-0">{money(c.monto)}</span>
 </div>
 <div className="h-2 rounded-full bg-muted overflow-hidden">
 <div className={cn("h-full rounded-full", i === 0 ?"bg-info":"bg-info/50")} style={{ width:`${Math.min(100, pct)}%`}} />
 </div>
 </div>
 );
 })}
 </CardContent>
 </Card>
 </div>

 <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
 {/* Clientes más valiosos */}
 <Card>
 <CardHeader>
 <h3 className="font-redonda t-titulo text-foreground">Clientes más valiosos</h3>
 <p className="t-meta text-muted-foreground">Lo que más cobró cada cliente en el periodo.</p>
 </CardHeader>
 <CardContent className="flex flex-col gap-2.5">
 {clientesFidelizacion.length === 0 && <p className="t-meta text-muted-foreground py-6 text-center">Sin ventas con cliente en el periodo.</p>}
 {clientesFidelizacion.slice(0, 5).map((client, index) => (
 <div key={client.clave} className="p-3 rounded-2xl border border-border bg-card flex items-center justify-between gap-3">
 <div className="flex items-center gap-2.5 min-w-0 flex-1">
 <RankBadge n={index + 1} />
 <div className="min-w-0 flex-1">
 <p className="t-cuerpo-fuerte text-foreground truncate">{client.nombre}</p>
 <p className="t-meta text-muted-foreground">{client.visitas} {client.visitas === 1 ? 'venta' : 'ventas'}</p>
 </div>
 </div>
 <span className="t-cuerpo-fuerte text-foreground shrink-0">{money(client.gasto)}</span>
 </div>
 ))}
 </CardContent>
 </Card>

 {/* Resumen de fidelización */}
 <Card>
 <CardHeader>
 <h3 className="font-redonda t-titulo text-foreground">Resumen de fidelización</h3>
 <p className="t-meta text-muted-foreground">Clientes con consumo, recurrencia y cobrado por cliente.</p>
 </CardHeader>
 <CardContent className="flex flex-col gap-3">
 <div className="flex items-center justify-between">
 <span className="t-cuerpo-fuerte text-foreground">Total clientes</span>
 <span className="t-cuerpo-fuerte text-foreground">{clientes.length}</span>
 </div>
 <div className="flex items-center justify-between">
 <span className="t-cuerpo-fuerte text-foreground">Clientes con consumo en el periodo</span>
 <span className="t-cuerpo-fuerte text-foreground">{clientesFidelizacion.length}</span>
 </div>
 <div className="flex items-center justify-between">
 <span className="t-cuerpo-fuerte text-foreground">Clientes recurrentes (2 o más ventas)</span>
 <span className="t-cuerpo-fuerte text-foreground">{clientesRecurrentes}{clientesFidelizacion.length > 0 && ` · ${((clientesRecurrentes / clientesFidelizacion.length) * 100).toFixed(0)}%`}</span>
 </div>
 <div className="flex items-center justify-between">
 <span className="t-cuerpo-fuerte text-foreground">Cobrado por cliente</span>
 <span className="t-cuerpo-fuerte text-foreground">{money(gastoPorCliente)}</span>
 </div>
 </CardContent>
 </Card>
 </div>
 </main>
 </PageContent>
 </PageFrame>
 );
}
