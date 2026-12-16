/** Minúsculas, sin tildes ni signos: «Ñoquis a la Crème» → «noquis a la creme». */
export const normalizarBusqueda = (s: string | null | undefined) =>
  (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Búsqueda tolerante: ignora tildes y mayúsculas, no importa el orden de las palabras y
 * acepta palabras incompletas («pol par» encuentra «Pollo a la parrilla»). Cada palabra
 * escrita debe aparecer en alguna parte del texto.
 */
export function coincideBusqueda(texto: string | null | undefined, consulta: string): boolean {
  const palabras = normalizarBusqueda(consulta).split(' ').filter(Boolean);
  if (palabras.length === 0) return true;
  const t = normalizarBusqueda(texto);
  return palabras.every((p) => t.includes(p));
}
