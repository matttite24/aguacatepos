import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export function Tarjeta({ label, description, value, d, icon, invertir }: { label: string; description: string; value: string; d?: number | null; icon: React.ReactNode; invertir?: boolean }) {
  const bueno = d == null ? true : invertir ? d <= 0 : d >= 0;
  return (
    <Card>
      <CardContent className="flex flex-col justify-between gap-3">
        <div className="flex items-start justify-between">
          <div className="flex flex-col gap-1 min-w-0">
            <span className="font-redonda t-cifra text-foreground">{value}</span>
            <span className="t-etiqueta text-muted-foreground">{label}</span>
            <span className="t-meta text-muted-foreground leading-snug">{description}</span>
          </div>
          <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-muted text-muted-foreground">{icon}</div>
        </div>
        {d != null && (Math.abs(d) < 0.05
          ? <Badge variant="secondary" className="w-fit t-dato bg-muted text-muted-foreground">Sin cambio</Badge>
          : <Badge variant="secondary" className={cn('w-fit t-dato', bueno ? 'bg-success-soft text-success-foreground' : 'bg-destructive-soft text-destructive')}>
            {d >= 0 ? '↑' : '↓'} {Math.abs(d).toFixed(1)}%
          </Badge>)}
      </CardContent>
    </Card>
  );
}

/** Tarjeta de detalle: varias cifras secundarias en filas, con su variación si la hay. */
export function Detalle({ titulo, icon, filas }: { titulo: string; icon: React.ReactNode; filas: Array<{ label: string; valor: string; d?: number | null; invertir?: boolean }> }) {
  return (
    <Card>
      <CardHeader>
        <h3 className="font-redonda t-titulo text-foreground flex items-center gap-2"><span className="text-muted-foreground">{icon}</span>{titulo}</h3>
      </CardHeader>
      <CardContent className="flex flex-col divide-y divide-border">
        {filas.map((f) => {
          const bueno = f.d == null ? true : f.invertir ? f.d <= 0 : f.d >= 0;
          return (
            <div key={f.label} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
              <span className="t-cuerpo text-muted-foreground">{f.label}</span>
              <span className="flex items-center gap-2 shrink-0">
                {f.d != null && (Math.abs(f.d) < 0.5
                  ? <span className="t-dato tabular-nums text-muted-foreground">= 0%</span>
                  : <span className={cn('t-dato tabular-nums', bueno ? 'text-success-foreground' : 'text-destructive')}>{f.d >= 0 ? '↑' : '↓'} {Math.abs(f.d).toFixed(0)}%</span>)}
                <span className="t-cuerpo-fuerte text-foreground tabular-nums">{f.valor}</span>
              </span>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

export function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-redonda t-titulo text-secondary-foreground">{titulo}</h2>
      {children}
    </section>
  );
}

export function Barra({ n, nombre, detalle, valor, pct }: { n: number; nombre: string; detalle: string; valor: string; pct: number }) {
  return (
    <div>
      <div className="flex items-start justify-between gap-3 mb-1.5">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <span className={cn('shrink-0 h-6 min-w-8 px-2 rounded-full inline-flex items-center justify-center t-dato tabular-nums', n === 1 ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground')}>#{n}</span>
          <div className="min-w-0 flex-1">
            <p className="t-cuerpo-fuerte text-foreground truncate">{nombre}</p>
            <p className="t-meta text-muted-foreground">{detalle}</p>
          </div>
        </div>
        <span className="t-cuerpo-fuerte text-foreground shrink-0">{valor}</span>
      </div>
      <div className="h-2 rounded-full bg-muted overflow-hidden">
        <div className={cn('h-full rounded-full', n === 1 ? 'bg-info' : 'bg-info/50')} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
    </div>
  );
}

