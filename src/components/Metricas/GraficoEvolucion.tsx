import { AreaChart, Area, XAxis, CartesianGrid } from 'recharts';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { cn } from '@/lib/utils';
import { money, etiquetaEje, etiquetaTooltip } from '../../lib/metricasUtil';

export interface PuntoEvolucion { fecha: string; monto: number; anterior?: number; fechaAnterior?: string }

interface Props {
  titulo: string;
  descripcion: string;
  data: PuntoEvolucion[];
  config: ChartConfig;
  comparar: boolean;
  onToggleComparar: () => void;
  /** Texto cuando no hay nada que graficar; si es null se dibuja el gráfico. */
  vacio: string | null;
}

/** Área de evolución con comparación contra el periodo anterior (la usan Restaurante y Hotel). */
export function GraficoEvolucion({ titulo, descripcion, data, config, comparar, onToggleComparar, vacio }: Props) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h3 className="font-redonda t-titulo text-foreground">{titulo}</h3>
            <p className="t-meta text-muted-foreground">{descripcion}</p>
          </div>
          <button type="button" aria-pressed={comparar} onClick={onToggleComparar}
            className={cn('h-8 pointer-coarse:h-11 px-3 rounded-full border t-dato whitespace-nowrap cursor-pointer transition-colors shrink-0',
              comparar ? 'bg-muted text-foreground border-border' : 'bg-card text-muted-foreground border-border hover:text-foreground')}>
            {comparar ? 'Comparando con periodo anterior' : 'Comparar con periodo anterior'}
          </button>
        </div>
      </CardHeader>
      <CardContent>
        {vacio !== null ? (
          <div className="h-[230px] w-full flex items-center justify-center t-meta text-muted-foreground">{vacio}</div>
        ) : (
          <ChartContainer config={config} className="h-[230px] w-full">
            <AreaChart data={data}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="fecha" tickLine={false} axisLine={false} tickMargin={8} tickFormatter={etiquetaEje} />
              <ChartTooltip content={<ChartTooltipContent
                labelFormatter={(_l, payload) => {
                  const p = payload?.[0]?.payload as PuntoEvolucion | undefined;
                  if (!p) return null;
                  return comparar && p.fechaAnterior ? `${etiquetaTooltip(p.fecha)} · antes ${etiquetaTooltip(p.fechaAnterior)}` : etiquetaTooltip(p.fecha);
                }}
                formatter={(value, name) => (
                  <div className="flex w-full items-center justify-between gap-4">
                    <span className="text-muted-foreground">{name === 'anterior' ? 'Periodo anterior' : 'Este periodo'}</span>
                    <span className="font-mono font-bold text-foreground tabular-nums">{money(Number(value))}</span>
                  </div>
                )} />} />
              {comparar && <Area dataKey="anterior" type="monotone" fill="none" stroke="var(--color-anterior)" strokeWidth={2} strokeDasharray="5 4" dot={false} />}
              <Area dataKey="monto" type="monotone" fill="var(--color-monto)" fillOpacity={0.2} stroke="var(--color-monto)" strokeWidth={2} />
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
