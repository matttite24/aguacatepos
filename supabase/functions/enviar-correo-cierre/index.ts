import { createClient } from "jsr:@supabase/supabase-js@2";

// Envía por Resend el resumen de un cierre de turno al administrador: totales, cobros por método y origen, y lo que quedó
// pendiente (comprobantes, facturas, saldos, créditos). Todo se lee de `cierres_turno` en la base: el cliente solo manda
// el id del cierre, nunca el contenido ni el destinatario.
// Secretos: RESEND_API_KEY, RESEND_FROM ("El Jardín <reservas@tudominio.com>"), opcional RESEND_REPLY_TO.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const dinero = (n: unknown) => `$${(Number(n) || 0).toFixed(2)}`;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERDE = "#2f5a45";
const AMBAR = "#8a5200";

interface Ticket {
  fecha?: string; responsable?: string; origenes?: string[]; omitidos?: string[]; cobrosDe?: string;
  totalCobrado?: number; totalReembolsado?: number; saldoPendiente?: number; ventas?: number; anuladas?: number;
  pagos?: { efectivo?: number; tarjeta?: number; transferencia?: number; otros?: number };
  porOrigen?: Array<{ titulo: string; total: number; lineas: Array<{ label: string; monto: number; sub?: boolean }> }>;
  sinComprobante?: number; sinFactura?: number;
  creditos?: { cantidad: number; total: number };
  novedades?: string;
  detalle?: {
    sinComprobante?: Array<{ cliente: string; metodo: string; monto: number }>;
    sinFactura?: Array<{ cliente: string; referencia: string; monto: number }>;
    pendientes?: Array<{ cliente: string; referencia: string; saldo: number }>;
    creditos?: Array<{ cliente: string; referencia: string; monto: number }>;
  };
}

const titulo = (t: string) => `<tr><td style="padding:22px 0 8px;font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:${VERDE}">${esc(t)}</td></tr>`;
const fila = (a: string, b: string, fuerte = false) =>
  `<tr><td style="padding:5px 0;border-bottom:1px solid #ecedea;font-size:14px;${fuerte ? "font-weight:700" : "color:#333"}">${a}</td><td align="right" style="padding:5px 0;border-bottom:1px solid #ecedea;font-size:14px;white-space:nowrap;${fuerte ? "font-weight:700" : ""}">${b}</td></tr>`;
const tabla = (filas: string) => `<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${filas}</table></td></tr>`;

/** Lista de pendientes: hasta 15 filas y cuántas más hay. */
function pendientes<T>(titulo_: string, vacioOk: string, lista: T[] | undefined, conteo: number, fila_: (x: T) => [string, string]) {
  const l = lista ?? [];
  if (conteo === 0 && l.length === 0) return `<tr><td style="padding:4px 0;font-size:13px;color:${VERDE}">✓ ${esc(vacioOk)}</td></tr>`;
  const mostrar = l.slice(0, 15).map((x) => { const [a, b] = fila_(x); return fila(a, b); }).join("");
  const resto = Math.max(conteo, l.length) - Math.min(l.length, 15);
  return `<tr><td style="padding:4px 0 6px;font-size:13px;font-weight:700;color:${AMBAR}">${esc(titulo_)} (${Math.max(conteo, l.length)})</td></tr>
    ${l.length ? tabla(mostrar) : ""}
    ${resto > 0 ? `<tr><td style="padding:4px 0;font-size:12px;color:#777">y ${resto} más en el reporte del cierre</td></tr>` : ""}`;
}

function render(t: Ticket, org: string, cierre: { fecha_dia: string; usuario_nombre: string }): { html: string; pendientesN: number } {
  const p = t.pagos ?? {};
  const sinComp = t.detalle?.sinComprobante, sinFac = t.detalle?.sinFactura, pend = t.detalle?.pendientes, cred = t.detalle?.creditos;
  const nSinComp = t.sinComprobante ?? sinComp?.length ?? 0;
  const nSinFac = t.sinFactura ?? sinFac?.length ?? 0;
  const nPend = pend?.length ?? 0;
  const pendientesN = nSinComp + nSinFac + nPend;

  const porOrigen = (t.porOrigen ?? []).filter((o) => o.total > 0).map((o) =>
    fila(esc(o.titulo), dinero(o.total), true) + o.lineas.map((l) => fila(`<span style="padding-left:${l.sub ? 28 : 14}px;font-size:13px;color:#555">${esc(l.label)}</span>`, `<span style="font-size:13px;color:#555">${dinero(l.monto)}</span>`)).join("")
  ).join("");

  const estado = pendientesN === 0
    ? `<span style="display:inline-block;padding:5px 12px;border-radius:4px;font-size:11px;font-weight:800;letter-spacing:1.1px;text-transform:uppercase;color:${VERDE};background:#dfeae1">Sin acciones pendientes</span>`
    : `<span style="display:inline-block;padding:5px 12px;border-radius:4px;font-size:11px;font-weight:800;letter-spacing:1.1px;text-transform:uppercase;color:${AMBAR};background:#f8ecd0">${pendientesN} ${pendientesN === 1 ? "acción pendiente" : "acciones pendientes"}</span>`;

  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f4f5f2;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1a1a1a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:12px"><tr><td style="padding:28px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="border-bottom:2px solid ${VERDE};padding-bottom:12px"><div style="font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:${VERDE}">Cierre de turno</div>
  <div style="font-size:20px;font-weight:700;margin-top:2px">${esc(org)}</div>
  <div style="font-size:13px;color:#555;margin-top:2px">${esc(t.fecha || cierre.fecha_dia)} · Cierre por ${esc(t.responsable || cierre.usuario_nombre)}${t.cobrosDe ? ` · Cobros de ${esc(t.cobrosDe)}` : ""}</div>
  ${t.origenes?.length ? `<div style="font-size:12px;color:#777;margin-top:2px">Orígenes: ${esc(t.origenes.join(", "))}${t.omitidos?.length ? ` · Omitidos: ${esc(t.omitidos.join(", "))}` : ""}</div>` : ""}
  <div style="margin-top:10px">${estado}</div></td></tr>

${titulo("Resumen")}
${tabla(
    fila("Total cobrado", dinero(t.totalCobrado), true) +
    fila("Reembolsos", dinero(t.totalReembolsado)) +
    fila("Saldo pendiente de cobro", dinero(t.saldoPendiente)) +
    fila("Ventas del turno", `${t.ventas ?? 0}${t.anuladas ? ` (+${t.anuladas} anuladas)` : ""}`) +
    (t.creditos && t.creditos.cantidad > 0 ? fila(`Ventas a crédito (${t.creditos.cantidad})`, dinero(t.creditos.total)) : "")
  )}

${titulo("Cobros por método")}
${tabla(fila("Efectivo", dinero(p.efectivo)) + fila("Tarjeta", dinero(p.tarjeta)) + fila("Transferencia", dinero(p.transferencia)) + ((p.otros ?? 0) > 0 ? fila("Otros", dinero(p.otros)) : ""))}

${porOrigen ? titulo("Cobros por origen") + tabla(porOrigen) : ""}

${titulo("Acciones pendientes")}
${pendientes("Cobros sin comprobante", "Todos los cobros tienen comprobante", sinComp, nSinComp, (x) => [`${esc(x.cliente)} <span style="color:#777">· ${esc(x.metodo)}</span>`, dinero(x.monto)])}
${pendientes("Ventas sin factura", "Todas las ventas cobradas están facturadas", sinFac, nSinFac, (x) => [`${esc(x.cliente)} <span style="color:#777">· ${esc(x.referencia)}</span>`, dinero(x.monto)])}
${pendientes("Ventas con saldo por cobrar", "No quedan saldos por cobrar", pend, nPend, (x) => [`${esc(x.cliente)} <span style="color:#777">· ${esc(x.referencia)}</span>`, dinero(x.saldo)])}
${cred?.length ? pendientes("Ventas a crédito del turno", "", cred, cred.length, (x) => [`${esc(x.cliente)} <span style="color:#777">· ${esc(x.referencia)}</span>`, dinero(x.monto)]) : ""}

${titulo("Novedades de caja")}
<tr><td style="font-size:13px;line-height:1.5;color:#333;white-space:pre-line">${esc((t.novedades ?? "").trim() || "Sin novedades.")}</td></tr>
</table>
<p style="margin:26px 0 0;padding-top:12px;border-top:1px solid #ecedea;font-size:11px;color:#999">Correo automático del POS. El reporte completo está en Centro de Ventas › cierres del día.</p>
</td></tr></table></td></tr></table></body></html>`;
  return { html, pendientesN };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const resendKey = Deno.env.get("RESEND_API_KEY");
    const from = Deno.env.get("RESEND_FROM");
    if (!url || !serviceKey) return json({ error: "Missing Supabase env vars" }, 500);
    if (!resendKey || !from) return json({ error: "Falta RESEND_API_KEY o RESEND_FROM" }, 500);
    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "No autorizado" }, 401);
    const { data: u, error: ue } = await admin.auth.getUser(token);
    if (ue || !u.user) return json({ error: "Sesión inválida" }, 401);

    const { cierre_id } = (await req.json()) as { cierre_id?: string };
    if (!cierre_id || !/^[0-9a-f-]{36}$/i.test(cierre_id)) return json({ error: "Datos inválidos" }, 400);

    const { data: cierre, error } = await admin.from("cierres_turno")
      .select("id, organization_id, fecha_dia, usuario_nombre, resumen, correo_enviado_at").eq("id", cierre_id).maybeSingle();
    if (error) return json({ error: error.message }, 500);
    if (!cierre) return json({ ok: true, enviado: false, motivo: "cierre no encontrado" });

    // El llamador debe ser un usuario activo de la organización del cierre.
    const orgId = cierre.organization_id as string;
    const { data: perfil } = await admin.from("usuarios").select("id").eq("user_id", u.user.id).eq("organization_id", orgId).eq("activo", true).maybeSingle();
    if (!perfil) return json({ error: "Sin acceso" }, 403);
    if (cierre.correo_enviado_at) return json({ ok: true, enviado: false, motivo: "ya enviado" });

    // Destinatarios: los correos de cierres de Ajustes; si no hay, los administradores de la organización.
    const { data: org } = await admin.from("organizaciones").select("*").eq("id", orgId).maybeSingle();
    let para = String(org?.email_cierres ?? "").split(/[,;\s]+/).map((e: string) => e.trim()).filter((e: string) => EMAIL.test(e));
    if (para.length === 0) {
      const { data: admins } = await admin.from("usuarios").select("user_id").eq("organization_id", orgId).eq("rol", "admin").eq("activo", true);
      const correos = await Promise.all((admins ?? []).map(async (a: { user_id: string | null }) => a.user_id ? (await admin.auth.admin.getUserById(a.user_id)).data.user?.email ?? "" : ""));
      para = correos.filter((e) => EMAIL.test(e));
    }
    para = [...new Set(para)].slice(0, 10);
    if (para.length === 0) return json({ ok: true, enviado: false, motivo: "sin destinatarios: configura el correo de cierres en Ajustes" });

    const nombreOrg = String(org?.nombre ?? "").trim() || "POS";
    const { html, pendientesN } = render((cierre.resumen ?? {}) as Ticket, nombreOrg, cierre as { fecha_dia: string; usuario_nombre: string });
    const direccionFrom = from.match(/<([^>]+)>/)?.[1] ?? from;
    const replyTo = String(org?.email ?? "").trim() || Deno.env.get("RESEND_REPLY_TO");
    const asunto = `Cierre de turno ${cierre.fecha_dia} · ${nombreOrg}${pendientesN > 0 ? ` · ${pendientesN} pendiente${pendientesN === 1 ? "" : "s"}` : ""}`;

    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `${nombreOrg.replace(/[<>"\r\n,;]/g, "").trim() || "POS"} <${direccionFrom}>`, to: para, subject: asunto, html,
        ...(replyTo && EMAIL.test(replyTo) ? { reply_to: replyTo } : {}),
      }),
    });
    if (!resp.ok) return json({ error: `Resend: ${(await resp.text()).slice(0, 300)}` }, 502);
    await admin.from("cierres_turno").update({ correo_enviado_at: new Date().toISOString() }).eq("id", cierre_id);
    return json({ ok: true, enviado: true, para: para.length });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Error interno" }, 500);
  }
});
