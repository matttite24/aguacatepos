// @ts-nocheck
import type { Comanda, ComandaItem, Pago, Reserva } from '../db/database';
import { getOrgCache } from '../lib/orgCache';
import { folioLabel } from '../lib/folio';
import { redondear2 } from '../lib/taxUtils';
import { ordenarItemsComanda } from '../lib/ordenComanda';

/**
 * Servicio de Formateo y Generación de Documentos de Impresión Térmica
 * Diseñado específicamente para impresoras estándar de 80mm (48 columnas)
 */

export interface PrinterConfig {
  columns: number; // Por defecto 48 (80mm)
}

const DEFAULT_CONFIG: PrinterConfig = {
  columns: 48,
};

/** Fecha y hora de creación de la comanda (no la de impresión): reimprimir una orden histórica conserva su día real. Sin `created_at`, la actual. */
function fechaComanda(comanda: { created_at?: string }): string {
  const d = comanda.created_at ? new Date(comanda.created_at) : new Date();
  return `${d.toLocaleDateString('es-ES')} ${d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
}
function fechaHoraComanda(comanda: { created_at?: string }): string {
  const d = comanda.created_at ? new Date(comanda.created_at) : new Date();
  return `${d.toLocaleDateString('es-ES')} ${d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
}

/** Cuándo es la reserva, en dos líneas grandes: «Miercoles, 16 de DIC.» y «19:00» (sin tildes: la impresora no las trae). */
function lineasFechaReserva(r: { fecha: string; hora: string }): [string, string] {
  const d = new Date(`${r.fecha}T12:00:00`);
  if (Number.isNaN(d.getTime())) return [r.fecha, r.hora];
  const sinTilde = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const semana = sinTilde(d.toLocaleDateString('es-ES', { weekday: 'long' }));
  const mes = sinTilde(d.toLocaleDateString('es-ES', { month: 'short' })).replace('.', '').toUpperCase();
  return [`${semana.charAt(0).toUpperCase()}${semana.slice(1)}, ${d.getDate()} de ${mes}.`, r.hora];
}

export function cleanHabitacionName(name: string): string {
  return name.replace(/^(HAB(ITACI[OÓ]N)?\.?\s*:?\s*)/i, '').trim();
}

/**
 * Separa "Hab. 1 (Cabaña Jacuzzi)" en tipo ("CABAÑA JACUZZI") y número ("1"),
 * para el bloque de cabecera "TIPO  NUM" de comandas/tickets con habitación.
 */
function splitHabitacionTipoNum(habitacionNombre: string): string {
  const tipo = habitacionNombre.match(/\(([^)]+)\)/)?.[1]?.trim().toUpperCase();
  const num = habitacionNombre.match(/Hab\.?\s*(\d+)/i)?.[1] ?? habitacionNombre.replace(/\D/g, '');
  return tipo ? `${tipo}  ${num}` : cleanHabitacionName(habitacionNombre).toUpperCase();
}

/** Línea de checkboxes en blanco para marcar a mano la forma de pago usada. */
function formaPagoLine(width: number = DEFAULT_CONFIG.columns): string {
  return `Tarjeta:[  ]  Transferencia:[  ]  Efectivo:[  ]`.substring(0, width);
}

/**
 * Bloque de datos de facturación a llenar a mano: cada campo en su propia
 * línea, con una línea de guiones completa debajo para escribir el dato.
 */
function datosFacturacionBlock(width: number = DEFAULT_CONFIG.columns): string {
  const campos = ['Razon Social:', 'RUC/CI/PS:', 'Correo:', 'Telefono:', 'Direccion:'];
  let s = `*Datos de facturacion (obligatorio):\n`;
  campos.forEach(campo => {
    s += `${campo}\n${'-'.repeat(width)}\n`;
  });
  return s;
}

// ESC/POS command helpers
const ESC = '\x1B';
const GS = '\x1D';
export const POS = {
  INIT: ESC + '@',
  BOLD_ON: ESC + 'E\x01',
  BOLD_OFF: ESC + 'E\x00',
  // Double width + double height
  SIZE_2X: ESC + '!\x30',
  // Double height only
  SIZE_TALL: ESC + '!\x10',
  // Double width only (24 columnas, altura normal)
  SIZE_WIDE: ESC + '!\x20',
  SIZE_NORMAL: ESC + '!\x00',
  ALIGN_CENTER: ESC + 'a\x01',
  ALIGN_LEFT: ESC + 'a\x00',
  CUT_FULL: GS + 'V\x41\x05',  // feed 5 + full cut
  CUT_PARTIAL: GS + 'V\x42\x04',  // feed 4 + partial cut
};

/**
 * Centra un texto dentro del ancho de columnas especificado
 */
export function alignCenter(text: string, width: number = DEFAULT_CONFIG.columns): string {
  if (text.length >= width) return text.substring(0, width);
  const leftPadding = Math.floor((width - text.length) / 2);
  return ' '.repeat(leftPadding) + text;
}

/**
 * Alinea un texto a la derecha
 */
export function alignRight(text: string, width: number = DEFAULT_CONFIG.columns): string {
  if (text.length >= width) return text.substring(0, width);
  return ' '.repeat(width - text.length) + text;
}

/**
 * Justifica un texto a la izquierda y otro a la derecha
 * "1x Hamburguesa.........................$12.00"
 */
export function justifyBetween(left: string, right: string, width: number = DEFAULT_CONFIG.columns, fillChar: string = ' '): string {
  const totalLength = left.length + right.length;
  if (totalLength >= width) {
    // Si excede, acortamos la parte izquierda
    const allowedLeftLength = width - right.length - 2;
    const truncatedLeft = left.substring(0, allowedLeftLength) + '..';
    const spaces = width - truncatedLeft.length - right.length;
    return truncatedLeft + fillChar.repeat(spaces) + right;
  }
  const spaces = width - totalLength;
  return left + fillChar.repeat(spaces) + right;
}

/**
 * Dibuja una línea divisoria (ej: "------------------------------------------------")
 */
export function drawDivider(char: string = '-', width: number = DEFAULT_CONFIG.columns): string {
  return char.repeat(width);
}

function truncateToWidth(text: string, width: number): string {
  if (text.length <= width) return text;
  if (width <= 3) return text.substring(0, width);
  return text.substring(0, width - 3) + '...';
}

function padEndWidth(text: string, width: number): string {
  const value = truncateToWidth(text, width);
  return value.padEnd(width, ' ');
}

function padStartWidth(text: string, width: number): string {
  const value = truncateToWidth(text, width);
  return value.padStart(width, ' ');
}

/**
 * Formatea una fila de producto típica para tickets de cobro:
 * "Cant Descripcion                            Total"
 * "1x   Hamburguesa doble con queso          $12.50"
 */
export function formatProductRow(cant: number, desc: string, total: number, width: number = DEFAULT_CONFIG.columns): string {
  const qtyCol = 4;
  const totalStr = `$${total.toFixed(2)}`;
  const totalCol = Math.max(8, totalStr.length);
  const descCol = Math.max(1, width - qtyCol - totalCol - 1);

  const qtyPart = padEndWidth(`${cant}`, qtyCol);
  const descPart = padEndWidth(desc, descCol);
  const totalPart = padStartWidth(totalStr, totalCol);

  return `${qtyPart} ${descPart}${totalPart}`;
}

// --- PLANTILLAS DE DOCUMENTOS ---

/** Subtotal, IVA y total tal como salen impresos (los mismos que muestra la pantalla). */
export interface TotalesTicket { subtotal: number; iva: number; total: number }

/** Pasa los totales de la pantalla (calcularTotalesComanda) al formato del ticket. */
export const totalesParaTicket = (t: { subtotalNeto: number; ivaTotal: number; total: number }): TotalesTicket => ({ subtotal: t.subtotalNeto, iva: t.ivaTotal, total: t.total });

/**
 * Cierra los totales de un ticket. Si quien imprime ya los calculó (con el IVA de cada producto, cortesías, etc.) se usan tal cual, para que
 * papel y pantalla digan lo mismo. Si no, se calculan aquí con la misma regla: el IVA se redondea una vez a centavos (mitad hacia arriba)
 * y el total es subtotal + IVA, de modo que las líneas del ticket siempre suman.
 */
function cerrarTotales(subtotalCrudo: number, ivaPercent: number, totales?: TotalesTicket): TotalesTicket {
  if (totales) return totales;
  const subtotal = redondear2(subtotalCrudo);
  const iva = redondear2(subtotalCrudo * (ivaPercent / 100));
  return { subtotal, iva, total: redondear2(subtotal + iva) };
}

interface PrintableItem extends Partial<ComandaItem> {
  nombre: string;
  precio: number;
  cantidad: number;
  qtyToPay?: number;
  es_bebida?: boolean;
  anulado_motivo?: string | null;
  // Ítems de una categoría marcada (ej. Entradas) van siempre primero en el
  // ticket de cocina — resuelto por el caller cruzando con categorías.
  imprimir_primero?: boolean;
}

/**
 * 1. COMANDA DE COCINA (TICKET DE PRODUCCIÓN)
 * Diseño ultra compacto, tipografía gigante simulada, sin precios ni totales.
 */
export function generarComandaCocina(
  comanda: Comanda,
  items: PrintableItem[],
  mesaNombre: string,
  esAdicional = false,
  habitacionNombre?: string,
  forPrinter = false,
  itemsAnulados?: PrintableItem[],
  /** Líneas extra bajo la fecha del encabezado (p. ej. datos de una reserva). */
  infoExtra?: string,
  /** Nota que se imprime al final de la comanda (p. ej. la nota de una reserva). */
  notaFinal?: string,
  /** Reserva: su fecha y hora van grandes arriba y la fecha de creación de la comanda no se imprime. */
  cuandoReserva?: { fecha: string; hora: string },
): string {
  // Shorthand: only emit ESC/POS sequences when printing
  const p = (cmd: string) => forPrinter ? cmd : '';

  let t = '';

  if (forPrinter) t += POS.INIT;

  const cleanMesa = mesaNombre.toUpperCase().replace('MESA ', 'MESA #');

  // Header: si hay habitación, va arriba; la mesa debajo. Ambas líneas en el
  // mismo tamaño grande (2x) para que no se vea angosta/desbalanceada.
  t += p(POS.ALIGN_CENTER) + p(POS.SIZE_2X) + p(POS.BOLD_ON);
  t += `------------------------\n`;
  if (habitacionNombre) {
    t += `${splitHabitacionTipoNum(habitacionNombre)}\n`;
    t += `${cleanMesa}\n`;
  } else {
    t += `    ${cleanMesa}\n`;
  }
  t += `------------------------\n`;
  t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF);

  if (cuandoReserva) {
    const [dia, hora] = lineasFechaReserva(cuandoReserva);
    t += p(POS.ALIGN_CENTER) + p(POS.SIZE_2X) + p(POS.BOLD_ON);
    t += `${dia}\n${hora}\n`;
    t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF);
    t += `------------------------\n`;
  }
  t += p(POS.ALIGN_LEFT);
  t += `COMANDA: #${folioLabel(comanda)}\n`;
  if (!cuandoReserva) t += `Fecha: ${fechaHoraComanda(comanda)}\n`;
  if (infoExtra) t += infoExtra;

  if (esAdicional) {
    t += '\n';
    t += p(POS.ALIGN_CENTER) + p(POS.SIZE_2X) + p(POS.BOLD_ON);
    t += `*** ADICIONAL ***\n`;
    t += p(POS.BOLD_OFF) + p(POS.SIZE_NORMAL) + p(POS.ALIGN_LEFT);
    t += `${'='.repeat(48)}\n\n`;
  } else {
    t += `${'='.repeat(48)}\n\n`;
  }

  const itemsActivos = items.filter(i => !i.anulado);
  // Entradas (o cualquier categoría marcada "imprimir primero") van antes
  // que el resto, sin importar el orden en que se agregaron al pedido —
  // sort() estable: dentro de cada grupo se conserva el orden original.
  // Mismo orden que la pantalla (entradas, el resto y al final las bebidas, cada grupo por hora de pedido): `ordenarItemsComanda` es la
  // fuente única. Aquí las bebidas van en su propio bloque, y los productos repetidos se juntan en una sola línea (la primera vez que salen).
  const itemsCocina = ordenarItemsComanda(itemsActivos.filter(i => !i.es_bebida));
  const itemsBebida = ordenarItemsComanda(itemsActivos.filter(i => i.es_bebida));

  function imprimirGrupo(groupItems: PrintableItem[]): string {
    let s = '';
    const groups: {
      [key: string]: {
        nombre: string;
        totalQty: number;
        subItems: Array<{ cantidad: number; modifiers: string[]; nota?: string }>;
      }
    } = {};

    groupItems.forEach(item => {
      const key = item.item_id || item.nombre;
      if (!groups[key]) {
        groups[key] = { nombre: item.nombre, totalQty: 0, subItems: [] };
      }
      groups[key].totalQty += item.cantidad;
      groups[key].subItems.push({
        cantidad: item.cantidad,
        modifiers: item.modificadores || [],
        nota: item.nota,
      });
    });

    const list = Object.values(groups);
    list.forEach((group, index) => {
      s += p(POS.SIZE_2X) + p(POS.BOLD_ON);
      s += `${group.totalQty}  ${group.nombre.toUpperCase()}\n`;
      s += p(POS.BOLD_OFF) + p(POS.SIZE_NORMAL);

      group.subItems.forEach(sub => {
        if (sub.modifiers.length > 0) {
          const modsStr = sub.modifiers.join(' · ').toUpperCase();
          s += group.subItems.length === 1 ? `   -> ${modsStr}\n` : `   (${sub.cantidad}) -> ${modsStr}\n`;
        }
        if (sub.nota) {
          const notaStr = sub.nota.toUpperCase();
          s += p(POS.SIZE_2X) + p(POS.BOLD_ON);
          s += group.subItems.length === 1 ? `   * NOTA: ${notaStr} *\n` : `   * NOTA (${sub.cantidad}): ${notaStr} *\n`;
          s += p(POS.BOLD_OFF) + p(POS.SIZE_NORMAL);
        }
      });
      if (index < list.length - 1) {
        s += `\n${'- '.repeat(24)}\n\n`;
      } else {
        s += '\n';
      }
    });
    return s;
  }

  const notasBlock = () => {
    let n = '\n\n';
    n += `Notas:\n`;
    if (notaFinal?.trim()) {
      n += p(POS.BOLD_ON) + `${notaFinal.trim().toUpperCase()}\n` + p(POS.BOLD_OFF);
    }
    n += `${'-'.repeat(48)}\n`;
    n += `${'-'.repeat(48)}\n`;
    n += '\n\n\n';
    return n;
  };

  if (itemsCocina.length > 0) {
    t += imprimirGrupo(itemsCocina);
    t += notasBlock();
  }

  if (itemsBebida.length > 0) {
    if (itemsCocina.length > 0) {
      if (forPrinter) {
        t += p(POS.CUT_PARTIAL);
      } else {
        t += `${'='.repeat(48)}\n`;
        t += `${' '.repeat(16)}RECORTAR AQUI${' '.repeat(19)}\n`;
        t += `${'='.repeat(48)}\n\n`;
      }
    }
    t += p(POS.ALIGN_CENTER) + p(POS.SIZE_2X) + p(POS.BOLD_ON);
    t += `------------------------\n`;
    if (habitacionNombre) {
      t += `${splitHabitacionTipoNum(habitacionNombre)}\n`;
      t += `${cleanMesa}\n`;
    } else {
      t += `    ${cleanMesa}\n`;
    }
    t += `------------------------\n`;
    t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF) + p(POS.ALIGN_LEFT);
    t += `COMANDA: #${folioLabel(comanda)}\n`;
    t += `Fecha: ${fechaHoraComanda(comanda)}\n`;
    if (esAdicional) {
      t += p(POS.BOLD_ON) + `\n*** PEDIDO ADICIONAL ***\n` + p(POS.BOLD_OFF);
      t += `${'='.repeat(48)}\n\n`;
    } else {
      t += `${'='.repeat(48)}\n\n`;
    }
    t += p(POS.ALIGN_CENTER) + p(POS.BOLD_ON);
    t += `BEBIDAS / BAR\n`;
    t += p(POS.BOLD_OFF) + p(POS.ALIGN_LEFT) + '\n';
    t += imprimirGrupo(itemsBebida);
    t += notasBlock();
  } else if (itemsCocina.length === 0) {
    t += notasBlock();
  }

  // Sección final: ítems anulados desde la última confirmación (se acabó
  // el insumo, error de cocina). No se borran del sistema — aquí solo se
  // avisa a cocina para que no los prepare / deje de prepararlos.
  if (itemsAnulados && itemsAnulados.length > 0) {
    if (forPrinter) {
      t += p(POS.CUT_PARTIAL);
    } else {
      t += `${'='.repeat(48)}\n`;
      t += `${' '.repeat(16)}RECORTAR AQUI${' '.repeat(19)}\n`;
      t += `${'='.repeat(48)}\n\n`;
    }
    t += p(POS.ALIGN_CENTER) + p(POS.SIZE_2X) + p(POS.BOLD_ON);
    t += `*** ITEMS ANULADOS ***\n`;
    t += p(POS.BOLD_OFF) + p(POS.SIZE_NORMAL) + p(POS.ALIGN_LEFT);
    t += `${'='.repeat(48)}\n\n`;
    itemsAnulados.forEach(item => {
      t += p(POS.BOLD_ON);
      t += `${item.cantidad}  ${item.nombre.toUpperCase()} — ANULADO\n`;
      t += p(POS.BOLD_OFF);
      if (item.anulado_motivo) {
        t += `   Motivo: ${item.anulado_motivo}\n`;
      }
      t += '\n';
    });
  }

  return t;
}

/**
 * 2. PRECUENTA (SUBTOTAL DE MESA)
 * Documento entregado al comensal para revisar consumos antes del pago.
 */
function armarTicketCliente(
  comanda: Comanda,
  items: PrintableItem[],
  mesaNombre: string,
  ivaPercent: number,
  pagos: Pago[],
  habitacionNombre: string | undefined,
  forPrinter: boolean,
  totales: TotalesTicket | undefined,
  opciones: { titulo: string; facturacion: boolean; ancho?: number },
): string {
  const p = (cmd: string) => forPrinter ? cmd : '';
  const W = opciones.ancho ?? 48;
  let t = '';

  if (forPrinter) t += POS.INIT;

  // ── Encabezado ──────────────────────────────────────────────────
  const orgName = getOrgCache().nombre || 'EL JARDIN';
  t += p(POS.ALIGN_CENTER) + p(POS.BOLD_ON) + p(POS.SIZE_2X);
  t += `${orgName.toUpperCase()}\n`;
  t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF);
  t += p(POS.ALIGN_LEFT);
  t += `${'-'.repeat(W)}\n`;

  // ── Info de la orden ────────────────────────────────────────────
  t += justifyBetween(`${opciones.titulo} #${folioLabel(comanda)}`, fechaComanda(comanda), W) + '\n';
  t += p(POS.BOLD_ON) + mesaNombre.toUpperCase() + p(POS.BOLD_OFF) + '\n';
  if (habitacionNombre) {
    t += `Habitacion: ${cleanHabitacionName(habitacionNombre)}\n`;
  }
  if (comanda.cliente && comanda.cliente !== 'Consumidor Final') {
    t += `Cliente: ${comanda.cliente}\n`;
  }
  if (comanda.mesero) {
    t += `Usuario: ${comanda.mesero}\n`;
  }
  t += `${'-'.repeat(W)}\n`;

  // ── Cabecera de columnas ────────────────────────────────────────
  t += p(POS.BOLD_ON);
  t += justifyBetween('CANT  DESCRIPCION', 'TOTAL', W) + '\n';
  t += p(POS.BOLD_OFF);
  t += `${'-'.repeat(W)}\n`;

  // ── Items ───────────────────────────────────────────────────────
  // Los ítems anulados no se cobran ni se muestran: esta precuenta es para
  // que el cliente revise lo que va a pagar, no un registro interno.
  let subtotal = 0;
  // Mismo orden que la pantalla: entradas, el resto y al final las bebidas.
  ordenarItemsComanda(items.filter(item => !item.anulado)).forEach(item => {
    const cortesiaQty = item.cortesia_cantidad || 0;
    const cantidadCobrable = Math.max(0, item.cantidad - cortesiaQty);
    const itemTotal = item.precio * cantidadCobrable;
    subtotal += itemTotal;
    t += formatProductRow(item.cantidad, item.nombre, itemTotal, W) + '\n';
    if (cortesiaQty > 0) {
      t += `     * CORTESÍA (${cortesiaQty})${item.cortesia_motivo ? `: ${item.cortesia_motivo.toUpperCase()}` : ''}\n`;
    }
    if (item.modificadores && item.modificadores.length > 0) {
      item.modificadores.forEach((mod: string) => {
        t += `     * ${mod.toUpperCase()}\n`;
      });
    }
    if (item.nota) {
      t += `     NOTA: ${item.nota.toUpperCase()}\n`;
    }
  });

  t += `${'-'.repeat(W)}\n`;

  // ── Totales ─────────────────────────────────────────────────────
  const { subtotal: subtotalT, iva, total } = cerrarTotales(subtotal, ivaPercent, totales);

  t += justifyBetween('Subtotal:', `$${subtotalT.toFixed(2)}`, W) + '\n';
  t += justifyBetween(`IVA (${ivaPercent}%):`, `$${iva.toFixed(2)}`, W) + '\n';
  t += `${'-'.repeat(W)}\n`;
  t += p(POS.BOLD_ON);
  t += justifyBetween('TOTAL:', `$${total.toFixed(2)}`, W) + '\n';
  t += p(POS.BOLD_OFF);

  // ── Pagos / Abonos ──────────────────────────────────────────────
  if (pagos && pagos.length > 0) {
    const totalPagado = pagos.reduce((acc, pg) => acc + pg.monto, 0);
    if (totalPagado > 0) {
      t += `${'-'.repeat(W)}\n`;
      t += justifyBetween('Ya cobrado:', `$${totalPagado.toFixed(2)}`, W) + '\n';
      const saldo = Math.max(0, total - totalPagado);
      t += p(POS.BOLD_ON) + justifyBetween('Saldo pendiente:', `$${saldo.toFixed(2)}`, W) + p(POS.BOLD_OFF) + '\n';
    }
  }

  // ── Datos de facturación ────────────────────────────────────────
  // Solo en la precuenta: el ticket que se entrega al cobrar es el mismo documento sin este bloque.
  if (opciones.facturacion) {
    t += `\n${'-'.repeat(W)}\n`;
    t += datosFacturacionBlock(W);
  }

  // ── Pie ─────────────────────────────────────────────────────────
  t += `\n`;
  t += p(POS.ALIGN_CENTER);
  t += `Documento interno sin validez tributaria.\n`;
  t += p(POS.ALIGN_LEFT);
  t += `\n${'-'.repeat(W)}\n`;
  t += `${formaPagoLine(W)}\n`;
  t += `${'-'.repeat(W)}\n`;
  t += '\n\n\n';

  return t;
}

/**
 * 2. PRECUENTA (SUBTOTAL DE MESA): documento que se entrega al comensal para revisar consumos antes del pago. Incluye los datos de
 * facturación a llenar a mano.
 */
export function generarPrecuenta(
  comanda: Comanda,
  items: PrintableItem[],
  mesaNombre: string,
  ivaPercent: number = 15,
  pagos: Pago[] = [],
  habitacionNombre?: string,
  forPrinter = false,
  totales?: TotalesTicket,
): string {
  return armarTicketCliente(comanda, items, mesaNombre, ivaPercent, pagos, habitacionNombre, forPrinter, totales, { titulo: 'PRECUENTA', facturacion: true });
}

/**
 * 3. TICKET DE PAGO (RECIBO FINAL): lo que se entrega al cliente al cobrar. Es EXACTAMENTE la precuenta (mismo encabezado, orden de
 * ítems, cortesías, notas, totales y pie) pero sin el bloque de datos de facturación.
 */
export function generarTicketPago(
  comanda: Comanda,
  items: PrintableItem[],
  pagos: Pago[],
  mesaNombre: string,
  ivaPercent: number = 15,
  width: number = DEFAULT_CONFIG.columns,
  habitacionNombre?: string,
  forPrinter = false,
  totales?: TotalesTicket,
): string {
  return armarTicketCliente(comanda, items, mesaNombre, ivaPercent, pagos, habitacionNombre, forPrinter, totales, { titulo: 'TICKET', facturacion: false, ancho: width });
}

/**
 * 2b. PRECUENTA CONSOLIDADA DE HABITACIÓN
 * Junta todas las comandas seleccionadas del checkout de habitación en un
 * solo documento, cada una con su propio detalle, y el total general al
 * final — para que el huésped revise todo su consumo antes de pagar.
 */
export function generarPrecuentaConsolidadaHabitacion(
  comandas: Array<{ comanda: Comanda; items: PrintableItem[] }>,
  mesaNombre: string,
  ivaPercent: number = 15,
  habitacionNombre?: string,
  forPrinter = false,
  // Cuando es true, omite los items incluidos en el plan del huésped
  // (precio 0) y solo deja los consumos que sí se cobran — para la
  // versión "Consumos" del checkout de habitación.
  soloConsumo = false,
  // Subcuenta de la habitación que se está cobrando (p. ej. una de las 2
  // familias de una villa). Solo se pasa si el cobro es de una sola subcuenta.
  subcuentaNombre?: string,
  // Huésped titular de la cuenta de la habitación.
  huesped?: string,
  // Subcuentas de la habitación: si lo que se imprime abarca más de una (cobro de «todas»), las comandas se agrupan por subcuenta,
  // cada grupo con su subtotal. `principalNombre` es el nombre de la cuenta principal (comandas sin subcuenta).
  subcuentas?: { lista: Array<{ id: string; nombre: string }>; principalNombre: string },
): string {
  const p = (cmd: string) => forPrinter ? cmd : '';
  const W = 48;
  let t = '';

  if (forPrinter) t += POS.INIT;

  // ── Encabezado ──────────────────────────────────────────────────
  const orgName = getOrgCache().nombre || 'EL JARDIN';
  t += p(POS.ALIGN_CENTER) + p(POS.BOLD_ON) + p(POS.SIZE_2X);
  t += `${orgName.toUpperCase()}\n`;
  t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF);
  t += p(POS.ALIGN_LEFT);
  t += `${'-'.repeat(W)}\n`;

  t += justifyBetween(soloConsumo ? 'CONSUMOS (SIN INCLUIDOS)' : 'PRECUENTA CONSOLIDADA', new Date().toLocaleDateString('es-ES'), W) + '\n';
  t += p(POS.BOLD_ON) + mesaNombre.toUpperCase() + p(POS.BOLD_OFF) + '\n';
  // La habitación solo se repite si viene con un nombre distinto al del encabezado (el checkout pasa el mismo nombre dos veces).
  if (habitacionNombre && cleanHabitacionName(habitacionNombre).toUpperCase() !== cleanHabitacionName(mesaNombre).toUpperCase()) {
    t += `Habitacion: ${cleanHabitacionName(habitacionNombre)}\n`;
  }
  if (huesped?.trim()) {
    t += p(POS.BOLD_ON) + `Huesped: ${huesped.trim()}` + p(POS.BOLD_OFF) + '\n';
  }
  if (subcuentaNombre) {
    t += p(POS.BOLD_ON) + `Subcuenta: ${subcuentaNombre}` + p(POS.BOLD_OFF) + '\n';
  }
  t += `${'-'.repeat(W)}\n`;

  // ── Una sección por comanda ─────────────────────────────────────
  let granSubtotal = 0;
  // Subtotal por tasa de IVA: cada comanda usa su propio IVA (snapshot o el
  // aplicado en el checkout); si no tiene, la tasa general recibida.
  const subtotalPorTasa = new Map<number, number>();
  // Imprime una comanda y devuelve lo que sumó al subtotal (0 si no tenía nada que mostrar).
  const imprimirComanda = ({ comanda, items }: { comanda: Comanda; items: PrintableItem[] }): number => {
    let subtotalComanda = 0;
    const itemsVisibles = ordenarItemsComanda(items
      .filter(item => !item.anulado)
      .filter(item => !soloConsumo || item.precio > 0));
    if (itemsVisibles.length === 0) return 0;
    const tasaComanda = comanda.iva_porcentaje ?? ivaPercent;

    const fechaComanda = comanda.created_at ? new Date(comanda.created_at).toLocaleDateString('es-ES') : '';
    t += p(POS.BOLD_ON);
    t += `Comanda #${folioLabel(comanda)}${fechaComanda ? ` (${fechaComanda})` : ''}\n`;
    t += p(POS.BOLD_OFF);
    t += justifyBetween('CANT  DESCRIPCION', 'VALOR', W) + '\n';
    t += `${'-'.repeat(W)}\n`;

    itemsVisibles.forEach(item => {
      const itemTotal = item.precio * item.cantidad;
      granSubtotal += itemTotal;
      subtotalComanda += itemTotal;
      subtotalPorTasa.set(tasaComanda, (subtotalPorTasa.get(tasaComanda) ?? 0) + itemTotal);
      t += formatProductRow(item.cantidad, item.nombre, itemTotal, W) + '\n';
      if (item.modificadores && item.modificadores.length > 0) {
        item.modificadores.forEach((mod: string) => {
          t += `     * ${mod.toUpperCase()}\n`;
        });
      }
      if (item.nota) {
        t += `     NOTA: ${item.nota.toUpperCase()}\n`;
      }
    });
    t += '\n';
    return subtotalComanda;
  };

  // Con más de una subcuenta en lo que se imprime, las comandas van agrupadas por subcuenta (la principal primero), cada grupo con su subtotal.
  const claveSub = (c: Comanda) => c.habitacion_subcuenta_id ?? null;
  const clavesPresentes = new Set(comandas.map(({ comanda }) => claveSub(comanda)));
  if (subcuentas && clavesPresentes.size > 1) {
    const orden: Array<string | null> = [null, ...subcuentas.lista.map(x => x.id)].filter(k => clavesPresentes.has(k));
    for (const clave of orden) {
      const nombre = clave === null ? subcuentas.principalNombre : subcuentas.lista.find(x => x.id === clave)?.nombre || 'Subcuenta';
      const delGrupo = comandas.filter(({ comanda }) => claveSub(comanda) === clave);
      const antesDelGrupo = t.length;
      t += p(POS.BOLD_ON) + `SUBCUENTA: ${nombre.toUpperCase()}` + p(POS.BOLD_OFF) + '\n';
      const trasTitulo = t.length;
      const sumaGrupo = delGrupo.reduce((acc, c) => acc + imprimirComanda(c), 0);
      // Un grupo sin nada que mostrar (todo en cortesía o anulado) no deja ni su título.
      if (t.length === trasTitulo) { t = t.slice(0, antesDelGrupo); continue; }
      t += justifyBetween(`Subtotal ${nombre}:`, `$${sumaGrupo.toFixed(2)}`, W) + '\n\n';
    }
  } else {
    comandas.forEach(c => { imprimirComanda(c); });
  }

  // ── Totales ─────────────────────────────────────────────────────
  // Una línea de IVA por cada tasa presente (un checkout puede mezclar 15% y 8%).
  const tasas = [...subtotalPorTasa.entries()].sort((x, y) => y[0] - x[0]);
  const ivaTotal = redondear2(tasas.reduce((acc, [tasa, sub]) => acc + sub * (tasa / 100), 0));
  const totalGeneral = redondear2(redondear2(granSubtotal) + ivaTotal);

  t += `${'-'.repeat(W)}\n`;
  t += justifyBetween('Subtotal:', `$${redondear2(granSubtotal).toFixed(2)}`, W) + '\n';
  if (tasas.length <= 1) {
    t += justifyBetween(`IVA (${tasas[0]?.[0] ?? ivaPercent}%):`, `$${ivaTotal.toFixed(2)}`, W) + '\n';
  } else {
    tasas.forEach(([tasa, sub]) => {
      t += justifyBetween(`IVA (${tasa}%) s/ $${sub.toFixed(2)}:`, `$${redondear2(sub * (tasa / 100)).toFixed(2)}`, W) + '\n';
    });
  }
  t += `${'-'.repeat(W)}\n`;
  t += p(POS.BOLD_ON) + p(POS.SIZE_2X);
  t += justifyBetween('A PAGAR:', `$${totalGeneral.toFixed(2)}`, W) + '\n';
  t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF);

  // ── Datos de facturación ────────────────────────────────────────
  t += `\n${'-'.repeat(W)}\n`;
  t += datosFacturacionBlock(W);

  // ── Pie ─────────────────────────────────────────────────────────
  t += `\n`;
  t += p(POS.ALIGN_CENTER);
  t += `Documento interno sin validez tributaria.\n`;
  t += p(POS.ALIGN_LEFT);
  t += `\n${'-'.repeat(W)}\n`;
  t += `${formaPagoLine(W)}\n`;
  t += `${'-'.repeat(W)}\n`;
  t += '\n\n\n';

  return t;
}

/**
 * TICKET DE RESERVA
 * Documento impreso con los detalles de una reserva y su pedido anticipado.
 */
export function generarTicketReserva(
  reserva: Reserva,
  items: PrintableItem[],
  zonaNombre: string,
  ivaPercent: number = 15,
  pagos: Pago[] = [],
  montoAbonado?: number,
  numeroReserva?: string | number,
  forPrinter = false,
): string {
  // Mismo diseño que la precuenta: encabezado, datos, columnas, totales y pie.
  const p = (cmd: string) => forPrinter ? cmd : '';
  const W = 48;
  const linea = `${'-'.repeat(W)}\n`;
  let t = '';

  if (forPrinter) t += POS.INIT;

  // ── Encabezado ──────────────────────────────────────────────────
  const orgName = getOrgCache().nombre || 'EL JARDIN';
  t += p(POS.ALIGN_CENTER) + p(POS.BOLD_ON) + p(POS.SIZE_2X);
  t += `${orgName.toUpperCase()}\n`;
  t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF);
  t += p(POS.ALIGN_LEFT);
  t += linea;

  // ── Info de la reserva ──────────────────────────────────────────
  t += justifyBetween(`RESERVA${numeroReserva ? ` #${numeroReserva}` : ''}`, new Date().toLocaleDateString('es-ES'), W) + '\n';
  t += p(POS.BOLD_ON) + (reserva.nombre || 'Sin nombre').toUpperCase() + p(POS.BOLD_OFF) + '\n';
  t += `Fecha: ${reserva.fecha}  Hora: ${reserva.hora}\n`;
  t += `Personas: ${reserva.personas}\n`;
  if (zonaNombre) t += `Zona: ${zonaNombre}\n`;
  if (reserva.telefono) t += `Telefono: ${reserva.telefono}\n`;
  if (reserva.nota) t += `Notas: ${reserva.nota}\n`;
  t += linea;

  const activos = items.filter(item => !item.anulado);
  if (activos.length > 0) {
    // ── Cabecera de columnas ──────────────────────────────────────
    t += p(POS.BOLD_ON);
    t += justifyBetween('CANT  DESCRIPCION', 'TOTAL', W) + '\n';
    t += p(POS.BOLD_OFF);
    t += linea;

    // ── Items ─────────────────────────────────────────────────────
    let subtotal = 0;
    activos.forEach(item => {
      const itemTotal = item.precio * item.cantidad;
      subtotal += itemTotal;
      t += formatProductRow(item.cantidad, item.nombre, itemTotal, W) + '\n';
      if (item.modificadores && item.modificadores.length > 0) {
        item.modificadores.forEach((mod: string) => {
          t += `     * ${mod.toUpperCase()}\n`;
        });
      }
      if (item.nota) {
        t += `     NOTA: ${item.nota.toUpperCase()}\n`;
      }
    });
    t += linea;

    // ── Totales ───────────────────────────────────────────────────
    const { subtotal: subtotalT, iva, total } = cerrarTotales(subtotal, ivaPercent);
    t += justifyBetween('Subtotal:', `$${subtotalT.toFixed(2)}`, W) + '\n';
    t += justifyBetween(`IVA (${ivaPercent}%):`, `$${iva.toFixed(2)}`, W) + '\n';
    t += linea;
    t += p(POS.BOLD_ON);
    t += justifyBetween('TOTAL:', `$${total.toFixed(2)}`, W) + '\n';
    t += p(POS.BOLD_OFF);

    // ── Abonos ────────────────────────────────────────────────────
    const totalPagado = montoAbonado ?? (pagos ? pagos.reduce((acc, pg) => acc + pg.monto, 0) : 0);
    if (totalPagado > 0) {
      t += linea;
      t += justifyBetween('Ya cobrado:', `$${totalPagado.toFixed(2)}`, W) + '\n';
      const saldo = Math.max(0, total - totalPagado);
      t += p(POS.BOLD_ON) + justifyBetween('Saldo pendiente:', `$${saldo.toFixed(2)}`, W) + p(POS.BOLD_OFF) + '\n';
    }
  } else {
    t += p(POS.ALIGN_CENTER) + 'Sin pedido anticipado.\n' + p(POS.ALIGN_LEFT);
  }

  // ── Pie ─────────────────────────────────────────────────────────
  t += `\n`;
  t += p(POS.ALIGN_CENTER);
  t += `Documento interno sin validez tributaria.\n`;
  t += p(POS.ALIGN_LEFT);
  t += '\n\n\n';

  return t;
}

export function generarPrecuentaDividida(
  comanda: Comanda,
  items: PrintableItem[],
  mesaNombre: string,
  nombrePagador: string,
  montoTotal: number,
  ivaPercent: number = 15,
  habitacionNombre?: string,
  forPrinter = false,
): string {
  const p = (cmd: string) => forPrinter ? cmd : '';
  const W = 48;
  let t = '';

  if (forPrinter) t += POS.INIT;

  // ── Encabezado ──────────────────────────────────────────────────
  const orgName = getOrgCache().nombre || 'EL JARDIN';
  t += p(POS.ALIGN_CENTER) + p(POS.BOLD_ON) + p(POS.SIZE_2X);
  t += `${orgName.toUpperCase()}\n`;
  t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF);
  t += p(POS.ALIGN_LEFT);
  t += `${'-'.repeat(W)}\n`;

  // ── Info de la orden ────────────────────────────────────────────
  t += justifyBetween(`PRECUENTA #${folioLabel(comanda)}`, fechaComanda(comanda), W) + '\n';
  t += p(POS.BOLD_ON) + mesaNombre.toUpperCase() + p(POS.BOLD_OFF) + '\n';
  if (habitacionNombre) {
    t += `Habitacion: ${cleanHabitacionName(habitacionNombre)}\n`;
  }
  if (nombrePagador) {
    t += `Cliente que paga: ${nombrePagador.toUpperCase()}\n`;
  }
  if (comanda.mesero) {
    t += `Usuario: ${comanda.mesero}\n`;
  }
  t += `${'-'.repeat(W)}\n`;

  // ── Cabecera de columnas ────────────────────────────────────────
  t += p(POS.BOLD_ON);
  t += justifyBetween('CANT  DESCRIPCION', 'TOTAL', W) + '\n';
  t += p(POS.BOLD_OFF);
  t += `${'-'.repeat(W)}\n`;

  // ── Items ───────────────────────────────────────────────────────
  let subtotal = 0;
  if (items && items.length > 0) {
    items.filter(item => !item.anulado).forEach(item => {
      const qty = item.qtyToPay || item.cantidad || 1;
      const itemTotal = item.precio * qty;
      subtotal += itemTotal;
      t += formatProductRow(qty, item.nombre, itemTotal, W) + '\n';
      if (item.modificadores && item.modificadores.length > 0) {
        item.modificadores.forEach((mod: string) => {
          t += `     * ${mod.toUpperCase()}\n`;
        });
      }
      if (item.nota) {
        t += `     NOTA: ${item.nota.toUpperCase()}\n`;
      }
    });
  } else {
    subtotal = montoTotal / (1 + ivaPercent / 100);
    t += formatProductRow(1, 'CONSUMO PARCIAL', montoTotal, W) + '\n';
  }

  t += `${'-'.repeat(W)}\n`;

  // ── Totales ─────────────────────────────────────────────────────
  const { subtotal: subtotalT, iva, total } = cerrarTotales(subtotal, ivaPercent);

  t += justifyBetween('Subtotal:', `$${subtotalT.toFixed(2)}`, W) + '\n';
  t += justifyBetween(`IVA (${ivaPercent}%):`, `$${iva.toFixed(2)}`, W) + '\n';
  t += `${'-'.repeat(W)}\n`;
  t += p(POS.BOLD_ON);
  t += justifyBetween('TOTAL PARCIAL:', `$${total.toFixed(2)}`, W) + '\n';
  t += p(POS.BOLD_OFF);

  // ── Datos de facturación ────────────────────────────────────────
  t += `\n${'-'.repeat(W)}\n`;
  t += datosFacturacionBlock(W);

  // ── Pie ─────────────────────────────────────────────────────────
  t += `\n`;
  t += p(POS.ALIGN_CENTER);
  t += `Documento interno sin validez tributaria.\n`;
  t += p(POS.ALIGN_LEFT);
  t += `\n${'-'.repeat(W)}\n`;
  t += `${formaPagoLine(W)}\n`;
  t += `${'-'.repeat(W)}\n`;
  t += '\n\n\n';

  return t;
}

/**
 * 4. REPORTE CONSOLIDADO DE COCINA
 * Muestra el pedido de varias mesas y al final un resumen de totales.
 */
export function generarReporteCocinaConsolidado(
  mesasData: Array<{
    mesaNombre: string;
    habitacionNombre?: string;
    items: PrintableItem[];
  }>
): string {
  let t = '';

  t += `REPORTE COCINA CONSOLIDADO\n`;
  t += `Fecha: ${new Date().toLocaleDateString('es-ES')} ${new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}\n`;
  t += `================================\n\n`;

  // Estructura global para totales
  const globalGroups: {
    [key: string]: {
      nombre: string;
      totalQty: number;
    }
  } = {};

  // Iterar por cada mesa
  mesasData.forEach((mesaData) => {
    t += `--- ${mesaData.mesaNombre.toUpperCase()} ---\n`;
    if (mesaData.habitacionNombre) {
      t += `HAB: ${cleanHabitacionName(mesaData.habitacionNombre).toUpperCase()}\n`;
    }

    // Agrupar items de la mesa
    const mesaGroups: {
      [key: string]: {
        nombre: string;
        totalQty: number;
        subItems: Array<{ cantidad: number; modifiers: string[]; nota?: string }>;
      }
    } = {};

    mesaData.items.forEach(item => {
      // Local
      const key = item.item_id || item.nombre;
      if (!mesaGroups[key]) {
        mesaGroups[key] = {
          nombre: item.nombre,
          totalQty: 0,
          subItems: []
        };
      }
      mesaGroups[key].totalQty += item.cantidad;
      mesaGroups[key].subItems.push({
        cantidad: item.cantidad,
        modifiers: item.modificadores || [],
        nota: item.nota
      });

      // Global
      if (!globalGroups[key]) {
        globalGroups[key] = {
          nombre: item.nombre,
          totalQty: 0
        };
      }
      globalGroups[key].totalQty += item.cantidad;
    });

    // Imprimir mesa
    const groupedList = Object.values(mesaGroups);
    groupedList.forEach((group) => {
      t += `[${group.totalQty}]  ${group.nombre.toUpperCase()}\n`;
      group.subItems.forEach(sub => {
        if (sub.modifiers.length > 0) {
          const modsStr = sub.modifiers.join(' · ').toUpperCase();
          if (group.subItems.length === 1) {
            t += `  ${modsStr}\n`;
          } else {
            t += `  ${sub.cantidad} = ${modsStr}\n`;
          }
        }
        if (sub.nota) {
          const notaStr = sub.nota.toUpperCase();
          if (group.subItems.length === 1) {
            t += `  NOTA: ${notaStr}\n`;
          } else {
            t += `  NOTA: ${sub.cantidad} = ${notaStr}\n`;
          }
        }
      });
    });
    t += '\n';
  });

  t += `================================\n`;
  t += `TOTALES GLOBALES\n`;
  t += `================================\n`;

  const globalList = Object.values(globalGroups);
  globalList.forEach(g => {
    t += `[${g.totalQty}]  ${g.nombre.toUpperCase()}\n`;
  });

  t += '\n\n\n';
  return t;
}

/**
 * SOLICITUD DE DATOS DE FACTURACIÓN
 * Ticket rápido, sin comanda asociada: se entrega al cliente para que llene
 * a mano sus datos de facturación antes de emitir la factura. Cada campo
 * lleva varias líneas en blanco debajo (no una sola línea de guiones) para
 * que haya espacio cómodo de escribir a mano.
 */
export function generarSolicitudDatosFacturacion(
  forPrinter = false,
): string {
  const p = (cmd: string) => forPrinter ? cmd : '';
  const W = 48;
  let t = '';

  if (forPrinter) t += POS.INIT;

  // ── Encabezado ──────────────────────────────────────────────────
  // El centrado "a mano" (alignCenter, con espacios) es solo para el
  // preview en pantalla, que quita los comandos ESC/POS (stripEscPos en
  // TicketPreviewModal) y por eso necesita el padding manual. Para la
  // impresora real basta el comando ALIGN_CENTER — si además se rellena
  // con espacios, la impresora centra un texto ya desplazado dentro del
  // ancho de columna y el título sale descuadrado.
  const orgName = getOrgCache().nombre || 'EL JARDIN';
  t += p(POS.ALIGN_CENTER) + p(POS.BOLD_ON) + p(POS.SIZE_2X);
  t += `${forPrinter ? orgName.toUpperCase() : alignCenter(orgName.toUpperCase(), W)}\n`;
  t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF);
  t += p(POS.ALIGN_LEFT);
  t += `${'-'.repeat(W)}\n`;
  t += `Fecha: ${new Date().toLocaleDateString('es-ES')}\n`;
  t += `${'-'.repeat(W)}\n\n`;

  t += `Por favor escriba sus datos de facturacion.\n`;
  t += `Please write your billing information.\n\n`;

  // ── Campos con espacio suficiente para escribir a mano ───────────
  const campos = [
    'RUC/Cedula/Pasaporte:',
    'Nombre/Name:',
    'Telefono/Phone:',
    'Direccion/Address:',
    'Email:',
  ];
  campos.forEach(campo => {
    t += p(POS.BOLD_ON) + `${campo}\n` + p(POS.BOLD_OFF);
    // Línea completa de guiones bajos para escribir encima, con una línea
    // en blanco antes y después para dar aire entre campos.
    t += `\n${'_'.repeat(W)}\n\n`;
  });

  // Mesa la anota el mesero al final, no el cliente.
  t += p(POS.BOLD_ON) + `Mesa:\n` + p(POS.BOLD_OFF);
  t += `\n${'_'.repeat(W)}\n\n`;

  t += p(POS.ALIGN_CENTER);
  t += `Gracias por llenar sus datos con claridad.\n`;
  t += `Thank you for filling in your details clearly.\n`;
  t += p(POS.ALIGN_LEFT);
  t += `\n\n\n`;

  return t;
}


/**
 * Ticket térmico del cierre de turno: totales, cobros por método y por origen, conteos de pendientes,
 * novedades y línea de firma. Las listas largas (sin factura, sin comprobante) van solo como conteo;
 * el detalle está en el asistente y en el reporte A4.
 */
export interface DatosTicketCierre {
    fecha: string;
    responsable: string;
    origenes: string[];
    omitidos: string[];
    /** Quién cobró lo que cubre este cierre: el nombre de la persona, o «Todos» (ausente en cierres anteriores). */
    cobrosDe?: string;
    totalCobrado: number;
    totalReembolsado: number;
    saldoPendiente: number;
    ventas: number;
    anuladas: number;
    pagos: { efectivo: number; tarjeta: number; transferencia: number; otros: number };
    porOrigen: Array<{ titulo: string; total: number; lineas: Array<{ label: string; monto: number; sub?: boolean }> }>;
    sinComprobante: number;
    sinFactura: number;
    /** Ventas a crédito registradas en el turno (constancia del crédito). */
    creditos?: { cantidad: number; total: number };
    novedades: string;
    /** Listas para el reporte A4 (el ticket térmico solo usa los conteos). */
    detalle?: {
      sinComprobante: Array<{ cliente: string; metodo: string; monto: number }>;
      sinFactura: Array<{ cliente: string; referencia: string; monto: number }>;
      pendientes: Array<{ cliente: string; referencia: string; saldo: number }>;
      creditos?: Array<{ cliente: string; referencia: string; monto: number }>;
    };
}

export function generarTicketCierreTurno(
  datos: DatosTicketCierre,
  forPrinter = false,
): string {
  const p = (cmd: string) => forPrinter ? cmd : '';
  const W = 48;
  const dinero = (n: number) => `$${n.toFixed(2)}`;
  let t = '';
  if (forPrinter) t += POS.INIT;

  const orgName = getOrgCache().nombre || 'EL JARDIN';
  t += p(POS.ALIGN_CENTER) + p(POS.BOLD_ON);
  t += `${forPrinter ? orgName.toUpperCase() : alignCenter(orgName.toUpperCase(), W)}\n`;
  t += `${forPrinter ? 'CIERRE DE TURNO' : alignCenter('CIERRE DE TURNO', W)}\n`;
  t += p(POS.BOLD_OFF) + p(POS.ALIGN_LEFT);
  t += `${'-'.repeat(W)}\n`;
  t += `${datos.fecha}\n`;
  t += `Cierre por: ${datos.responsable}\n`;
  if (datos.cobrosDe) t += `Cobros de: ${datos.cobrosDe}\n`;
  t += `Origenes: ${datos.origenes.join(', ')}\n`;
  if (datos.omitidos.length > 0) t += `Omitidos: ${datos.omitidos.join(', ')}\n`;
  t += `${'-'.repeat(W)}\n`;

  t += p(POS.BOLD_ON) + justifyBetween('TOTAL COBRADO', dinero(datos.totalCobrado), W) + '\n' + p(POS.BOLD_OFF);
  t += justifyBetween('Reembolsos', dinero(datos.totalReembolsado), W) + '\n';
  t += justifyBetween('Saldo pendiente', dinero(datos.saldoPendiente), W) + '\n';
  t += justifyBetween('Ventas', `${datos.ventas}${datos.anuladas > 0 ? ` (+${datos.anuladas} anuladas)` : ''}`, W) + '\n';
  t += `${'-'.repeat(W)}\n`;

  t += p(POS.BOLD_ON) + `COBROS POR METODO\n` + p(POS.BOLD_OFF);
  t += justifyBetween('Efectivo', dinero(datos.pagos.efectivo), W) + '\n';
  t += justifyBetween('Tarjeta', dinero(datos.pagos.tarjeta), W) + '\n';
  t += justifyBetween('Transferencia', dinero(datos.pagos.transferencia), W) + '\n';
  if (datos.pagos.otros > 0) t += justifyBetween('Otros', dinero(datos.pagos.otros), W) + '\n';

  const conCobros = datos.porOrigen.filter(o => o.total > 0);
  if (conCobros.length > 0) {
    t += `${'-'.repeat(W)}\n`;
    t += p(POS.BOLD_ON) + `COBROS POR ORIGEN\n` + p(POS.BOLD_OFF);
    for (const o of conCobros) {
      t += p(POS.BOLD_ON) + justifyBetween(o.titulo, dinero(o.total), W) + '\n' + p(POS.BOLD_OFF);
      for (const l of o.lineas) t += justifyBetween(`${l.sub ? '    ' : '  '}${l.label}`, dinero(l.monto), W) + '\n';
    }
  }

  t += `${'-'.repeat(W)}\n`;
  if (datos.creditos && datos.creditos.cantidad > 0) {
    t += justifyBetween(`Ventas a credito (${datos.creditos.cantidad})`, dinero(datos.creditos.total), W) + '\n';
  }
  t += justifyBetween('Cobros sin comprobante', String(datos.sinComprobante), W) + '\n';
  t += justifyBetween('Ventas sin factura', String(datos.sinFactura), W) + '\n';
  t += `${'-'.repeat(W)}\n`;

  t += p(POS.BOLD_ON) + `NOVEDADES DE CAJA\n` + p(POS.BOLD_OFF);
  t += `${datos.novedades.trim() || 'Sin novedades.'}\n`;
  t += `\n\n\n${'_'.repeat(W)}\n`;
  t += p(POS.ALIGN_CENTER) + `Firma de quien cierra\n` + p(POS.ALIGN_LEFT);
  t += `\n\n\n`;
  return t;
}


/** Ticket térmico mínimo de una reserva de hotel: quién, cuándo, dónde y el saldo. Sin tarifas por habitación ni historial. */
export interface DatosTicketReservaHotel {
  codigo?: string | null;
  /** Canal de la reserva (Booking, Directo…), junto al código. */
  origen?: string | null;
  cancelada?: boolean;
  huesped: string;
  telefono?: string | null;
  llegada: string;
  salida: string;
  noches: number;
  cabanas: Array<{ nombre: string; adultos: number; ninos: number; precio: number }>;
  extras?: Array<{ descripcion: string; monto: number }>;
  plan?: string | null;
  mascotas?: string[];
  notas?: string[];
  total: number;
  /** Solo si hay cobros registrados. */
  pagado?: number | null;
  saldo?: number | null;
}

export function generarTicketReservaHotel(d: DatosTicketReservaHotel, forPrinter = false): string {
  const p = (cmd: string) => forPrinter ? cmd : '';
  const W = 48;
  const dinero = (n: number) => `$${n.toFixed(2)}`;
  const linea = `${'-'.repeat(W)}\n`;
  let t = '';
  if (forPrinter) t += POS.INIT;

  const orgName = getOrgCache().nombre || 'El Jardin';
  const titulo = d.cancelada ? 'RESERVA CANCELADA' : 'RESERVA HOTEL';
  t += p(POS.ALIGN_CENTER) + p(POS.BOLD_ON);
  t += p(POS.SIZE_2X) + `${forPrinter ? titulo : alignCenter(titulo, W)}\n` + p(POS.SIZE_NORMAL);
  t += `${forPrinter ? orgName : alignCenter(orgName, W)}\n`;
  const codigoOrigen = [d.codigo ? `#${d.codigo}` : '', d.origen ?? ''].filter(Boolean).join(' - ');
  if (codigoOrigen) t += `${forPrinter ? codigoOrigen : alignCenter(codigoOrigen, W)}\n`;
  t += p(POS.BOLD_OFF) + p(POS.ALIGN_LEFT);
  t += linea;

  t += p(POS.BOLD_ON) + `Nombre: ${(d.huesped || 'Sin nombre').toUpperCase()}\n` + p(POS.BOLD_OFF);
  if (d.telefono) t += `Teléfono: ${d.telefono}\n`;
  t += linea;

  t += justifyBetween('Noches:', String(d.noches), W) + '\n';
  t += justifyBetween('Llegada:', d.llegada, W) + '\n';
  t += justifyBetween('Salida:', d.salida, W) + '\n';

  const totalHuespedes = ` Total de Huéspedes: ${d.cabanas.reduce((a, c) => a + c.adultos + c.ninos, 0)} `;
  const relleno = Math.max(0, W - totalHuespedes.length);
  t += p(POS.BOLD_ON) + '-'.repeat(Math.floor(relleno / 2)) + totalHuespedes + '-'.repeat(Math.ceil(relleno / 2)) + '\n' + p(POS.BOLD_OFF);

  t += p(POS.BOLD_ON) + justifyBetween('HABITACION', 'TOTAL', W) + '\n' + p(POS.BOLD_OFF);
  t += linea;

  for (const c of d.cabanas) {
    t += p(POS.BOLD_ON) + justifyBetween(c.nombre, `$ ${c.precio.toFixed(2)}`, W, '.') + '\n' + p(POS.BOLD_OFF);
    t += `${c.adultos} ${c.adultos === 1 ? 'adulto' : 'adultos'}${c.ninos > 0 ? `, ${c.ninos} ${c.ninos === 1 ? 'niño' : 'niños'}` : ''}\n`;
    if (d.plan) t += `Plan: ${d.plan}\n`;
  }
  t += linea;
  if (d.extras?.length) {
    t += p(POS.BOLD_ON) + justifyBetween('EXTRAS', 'TOTAL', W) + '\n' + p(POS.BOLD_OFF);
    t += linea;
    for (const e of d.extras) t += justifyBetween(e.descripcion, `$ ${e.monto.toFixed(2)}`, W, '.') + '\n';
    t += linea;
  }
  for (const m of d.mascotas ?? []) t += `Mascota: ${m}\n`;
  if (d.mascotas?.length) t += linea;

  const pagado = d.pagado ?? 0;
  const importe = (n: number) => n.toFixed(2);
  // Doble ancho: la línea mide 24 columnas.
  const W2 = W / 2;
  const saldo = importe(Math.max(0, d.saldo ?? d.total - pagado));
  t += p(POS.BOLD_ON) + p(POS.SIZE_WIDE);
  t += justifyBetween('TOTAL', importe(d.total), W2) + '\n';
  t += justifyBetween('ANTICIPO', importe(pagado), W2) + '\n';
  t += '-'.repeat(W2) + '\n';
  t += justifyBetween('POR COBRAR', saldo, W2) + '\n';
  t += p(POS.SIZE_NORMAL) + p(POS.BOLD_OFF);

  if (d.notas?.length) {
    t += linea;
    t += p(POS.BOLD_ON) + `Notas:\n` + p(POS.BOLD_OFF);
    for (const n of d.notas) t += `- ${n}\n`;
  }

  t += `${'*'.repeat(W)}\n`;
  t += p(POS.ALIGN_CENTER) + p(POS.BOLD_ON);
  t += `${forPrinter ? 'IMPORTANTE:' : alignCenter('IMPORTANTE:', W)}\n`;
  t += `${forPrinter ? 'Confirmar Datos de facturación con el cliente' : alignCenter('Confirmar Datos de facturación con el cliente', W)}\n`;
  t += p(POS.BOLD_OFF) + p(POS.ALIGN_LEFT);
  t += '\n\n\n';
  return t;
}
