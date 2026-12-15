import dayjs from 'dayjs'

export function money(value: number) {
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * Variación porcentual entre dos periodos. Devuelve null cuando no hay base de comparación
 * (el periodo anterior fue 0): no se inventa un «+100%».
 */
export function variacion(actual: number, anterior: number): number | null {
  if (!anterior) return null
  return ((actual - anterior) / Math.abs(anterior)) * 100
}

const ISO = /^\d{4}-\d{2}-\d{2}$/

/** Etiqueta corta para el eje X: las fechas ISO salen como DD/MM; las horas se dejan igual. */
export function etiquetaEje(valor: string) {
  return ISO.test(valor) ? dayjs(valor).format('DD/MM') : valor
}

/** Etiqueta completa para el tooltip. */
export function etiquetaTooltip(valor: string) {
  return ISO.test(valor) ? dayjs(valor).format('DD/MM/YYYY') : valor
}
