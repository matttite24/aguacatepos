import dayjs from 'dayjs';
import { nombreHuesped, totalConExtras, type ReservaHotel } from './hotelReservasApi';

// Exportación de reservas nuevas como conversiones offline (evento Purchase) para subir al dataset de Meta:
// Administrador de eventos › dataset › Subir eventos offline. Las primeras columnas son las que Meta empareja; el resto es detalle de apoyo.

const PREFIJOS: Array<[string, string]> = [['593', 'ec'], ['51', 'pe'], ['57', 'co'], ['34', 'es'], ['54', 'ar'], ['56', 'cl'], ['52', 'mx'], ['55', 'br'], ['49', 'de'], ['33', 'fr'], ['44', 'gb'], ['39', 'it'], ['1', 'us']];

/** Teléfono a formato E.164 (+593…). Vacío si no se puede saber el país con seguridad. */
export function telefonoE164(bruto: string | null | undefined): string {
  const t = (bruto ?? '').trim();
  if (!t) return '';
  const digitos = t.replace(/\D/g, '');
  if (t.startsWith('+')) return digitos.length >= 8 ? `+${digitos}` : '';
  if (t.startsWith('00') && digitos.length > 10) return `+${digitos.slice(2)}`;
  if (/^09\d{8}$/.test(digitos)) return `+593${digitos.slice(1)}`;
  if (/^5939\d{8}$/.test(digitos)) return `+${digitos}`;
  if (/^[2-9]\d{9}$/.test(digitos)) return `+1${digitos}`;
  if (/^1\d{10}$/.test(digitos)) return `+${digitos}`;
  return '';
}

const paisDeTelefono = (e164: string) => PREFIJOS.find(([p]) => e164.startsWith(`+${p}`))?.[1] ?? '';

const sinSimbolos = (s: string) => s.replace(/[^\p{L}\p{N}\s'-]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();

const MAL = new Set(['', '-', 'instagram']);
const INTERNOS = /@eljardin(misahualli|puyo)\.com$/i;

function correoLimpio(bruto: string): string {
  const e = bruto.replace(/\\/g, '').replace(/\s/g, '').toLowerCase();
  return MAL.has(e) || !e.includes('@') || INTERNOS.test(e) ? '' : e;
}

const celda = (v: string | number) => {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const COLUMNAS_META = [
  'email', 'phone', 'fn', 'ln', 'country', 'event_name', 'event_time', 'value', 'currency', 'order_id',
  // Detalle de la reserva (Meta lo ignora si no se mapea):
  'cabana', 'llegada', 'salida', 'noches', 'adultos', 'ninos', 'canal', 'estado', 'venta_tarifa', 'venta_extras', 'creada_por',
] as const;

export interface ResultadoExportMeta {
  csv: string;
  filas: number;
  total: number;
  /** Reservas dejadas fuera, con el motivo, para avisarlo antes de subir. */
  omitidas: Array<{ nombre: string; motivo: string }>;
}

/**
 * Reservas creadas entre `desde` y `hasta` (AAAA-MM-DD, ambos incluidos) como filas de compra.
 * Se omiten las canceladas o rechazadas, las de total 0 y las sin correo ni teléfono (Meta no podría emparejarlas).
 */
export function exportarReservasMeta(reservas: ReservaHotel[], desde: string, hasta: string): ResultadoExportMeta {
  const omitidas: ResultadoExportMeta['omitidas'] = [];
  const filas: string[][] = [];
  let total = 0;
  const vistas = new Set<string>();
  const ordenadas = reservas
    .filter((r) => { const d = dayjs(r.created_at).format('YYYY-MM-DD'); return d >= desde && d <= hasta; })
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  for (const r of ordenadas) {
    const nombre = nombreHuesped(r) || '(sin nombre)';
    if (r.estado === 'cancelada' || r.sync_estado === 'error') { omitidas.push({ nombre, motivo: 'cancelada o rechazada' }); continue; }
    const valor = Math.round(totalConExtras(r) * 100) / 100;
    if (valor <= 0) { omitidas.push({ nombre, motivo: 'total en 0' }); continue; }
    const email = correoLimpio(r.huesped_email ?? '');
    const phone = telefonoE164(r.huesped_telefono);
    if (!email && !phone) { omitidas.push({ nombre, motivo: 'sin correo ni teléfono' }); continue; }
    const orderId = r.cloudbeds_reservation_id || r.id;
    if (vistas.has(orderId)) continue;
    vistas.add(orderId);

    const partes = sinSimbolos(`${r.huesped_nombre} ${r.huesped_apellido}`).split(' ').filter(Boolean);
    const pais = (r.huesped_pais ?? '').trim().toLowerCase();
    total += valor;
    filas.push([
      email, phone, partes[0] ?? '', partes.slice(1).join(' '),
      /^[a-z]{2}$/.test(pais) ? pais : paisDeTelefono(phone) || 'ec',
      'Purchase', dayjs(r.created_at).format('YYYY-MM-DDTHH:mm:ssZ'), valor.toFixed(2), 'USD', orderId,
      r.cabana, r.llegada, r.salida, String(dayjs(r.salida).diff(dayjs(r.llegada), 'day')), String(r.adultos), String(r.ninos),
      r.adoptada ? r.fuente_nombre || 'Cloudbeds' : 'POS', r.sync_estado, r.total_estadia.toFixed(2), (valor - r.total_estadia).toFixed(2), r.usuario_nombre ?? '',
    ]);
  }
  const csv = [COLUMNAS_META.join(','), ...filas.map((f) => f.map(celda).join(','))].join('\n');
  return { csv, filas: filas.length, total: Math.round(total * 100) / 100, omitidas };
}

export function descargarCsv(csv: string, nombre: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${nombre}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
