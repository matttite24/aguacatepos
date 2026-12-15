import { type Mesa } from '../db/database';
import { showToast } from '@/lib/toast';
import { useUI } from '../context/UIContext';
import { createRxComanda, updateRxComanda, updateRxMesa, getVerticalRxDb, liberarMesaSiSinOperativas, siguienteFolio } from '../db/rxdb';
import { isOperativeComanda, pickComandaActiva, esMesaMultiple } from '../db/comandaState';
import { useAuth } from '../context/AuthContext';
import { nombreMesaCompleto } from '../lib/nombreMesa';

export function useTableActions() {
  const { openConfirm, openPrompt, activeSubcomandaId, setActiveSubcomandaId } = useUI();
  const { currentMesero, adminUser } = useAuth();

  const quienAnula = currentMesero?.nombre || (adminUser ? (adminUser.email?.split('@')[0] || 'Administrador') : 'Sistema');

  const getOrgId = () => localStorage.getItem('pos_active_org_id') || '';

  const findMesaComandas = async (mesaId: string, estadoFilter?: string) => {
    const orgId = getOrgId();
    const rxDb = await getVerticalRxDb();
    const selector: Record<string, unknown> = {
      mesa_id: mesaId,
      organization_id: orgId
    };

    if (estadoFilter) {
      selector.estado = estadoFilter;
    } else {
      selector.estado = { $nin: ['cerrado', 'facturado', 'anulada'] };
    }

    const docs = await rxDb.comandas.find({
      selector,
      sort: [{ updated_at: 'desc' }, { id: 'desc' }],
    }).exec();

    if (!estadoFilter) {
      return docs.filter((d: any) => isOperativeComanda(d.toJSON ? d.toJSON() : d));
    }
    return docs;
  };

  // La comanda sobre la que actúan cuenta/cobrar/reabrir: en Mesa Múltiple
  // es la subcomanda seleccionada; en una mesa normal, la única comanda.
  const findComandaActiva = async (mesaId: string, estadoFilter?: string) => {
    const docs = await findMesaComandas(mesaId, estadoFilter);
    return pickComandaActiva(docs as any[], activeSubcomandaId) as any | undefined;
  };

  const crearSubcomanda = async (mesa: Mesa, nombre: string) => {
    const orgId = getOrgId();
    const nextFolio = await siguienteFolio(orgId);
    const id = crypto.randomUUID();
    await createRxComanda({
      id,
      folio: nextFolio,
      mesa_id: mesa.id,
      mesa_nombre: mesa.nombre,
      mesero: currentMesero?.nombre || (adminUser ? (adminUser.email?.split('@')[0] || 'Administrador') : 'Sistema'),
      cliente: nombre,
      estado: 'pendiente',
      personas: 1,
      subcomanda_nombre: nombre,
      organization_id: orgId,
    });
    setActiveSubcomandaId(id);
    return id;
  };

  // Convierte una mesa ya abierta (con ítems) en Mesa Múltiple: la comanda
  // existente pasa a ser la primera subcomanda y se crea una segunda vacía
  // para poder repartir los productos entre ambas. Devuelve el id de la cuenta nueva.
  const activarMesaMultiple = async (mesa: Mesa, comanda: any): Promise<string> => {
    const cliente = (comanda.cliente || '').trim();
    const nombre = cliente && cliente !== 'Consumidor Final' && cliente !== 'Público General' ? cliente : 'Cuenta 1';
    await updateRxComanda(comanda.id, { subcomanda_nombre: nombre });
    const nuevaId = await crearSubcomanda(mesa, nombre === 'Cuenta 2' ? 'Cuenta 3' : 'Cuenta 2');
    setActiveSubcomandaId(comanda.id);
    return nuevaId;
  };

  const handleTableAction = async (
    mesa: Mesa, 
    action: string, 
    onComplete?: (action: string) => void,
    setCheckoutView?: (val: boolean) => void
  ) => {
    if (action === 'add_product') {
      onComplete?.('productos');
    } else if (action.startsWith('abrir:')) {
      const orgId = getOrgId();
      if (!orgId) {
        showToast.warning('No hay organización activa', 'Vincula un hotel para abrir mesas.');
        return;
      }
      const existingComandas = await findMesaComandas(mesa.id);

      const directComandas = existingComandas.filter((c: any) => !c.habitacion_cuenta_id);
      if (directComandas.length > 0) {
        onComplete?.('productos');
        return;
      }

      const rawPayload = action.slice('abrir:'.length);
      let customerNameFromSidebar = '';
      let guestCount = 1;
      let clientId: string | undefined = undefined;
      let habitacionCuentaId: string | undefined = undefined;
      let mesaMultiple = false;

      try {
        const decoded = JSON.parse(atob(rawPayload));
        customerNameFromSidebar = (decoded?.customerName || '').trim();
        guestCount = parseInt(String(decoded?.guestCount || '1'));
        clientId = decoded?.clientId || undefined;
        habitacionCuentaId = decoded?.habitacionCuentaId || undefined;
        mesaMultiple = !!decoded?.mesaMultiple;
      } catch {
        const parts = action.split(':');
        customerNameFromSidebar = parts[1]?.trim();
        guestCount = parseInt(parts[2] || '1');
        clientId = parts[3] || undefined;
        habitacionCuentaId = parts[4] || undefined;
      }
      const comandaId = crypto.randomUUID();

      const finalCliente = customerNameFromSidebar || 'Consumidor Final';
      const finalClientId = customerNameFromSidebar ? (clientId || undefined) : undefined;
      try {
        const rxDb = await getVerticalRxDb();
        const nextFolio = await siguienteFolio(orgId);

        await createRxComanda({
          id: comandaId,
          folio: nextFolio,
          mesa_id: mesa.id,
          mesa_nombre: mesa.nombre,
          mesero: currentMesero?.nombre || (adminUser ? (adminUser.email?.split('@')[0] || 'Administrador') : 'Sistema'),
          cliente: finalCliente,
          cliente_id: finalClientId,
          habitacion_cuenta_id: habitacionCuentaId,
          sincronizado: habitacionCuentaId ? false : undefined,
          estado: 'pendiente',
          personas: guestCount,
          // Mesa Múltiple: la primera subcomanda toma el nombre del cliente
          // (o "Cuenta 1"); luego se agregan más desde el sidebar.
          subcomanda_nombre: mesaMultiple ? (customerNameFromSidebar || 'Cuenta 1') : undefined,
          organization_id: orgId,
        });
        if (mesaMultiple) setActiveSubcomandaId(comandaId);

        const inserted = await rxDb.comandas.findOne(comandaId).exec();
        if (!inserted) {
          throw new Error('La comanda no se guardó en RxDB');
        }

        await updateRxMesa(mesa.id, {
          estado: 'ocupada',
        });

        onComplete?.('productos');
        setTimeout(() => {
          showToast.success(`${mesa.nombre} abierta`, `Servicio iniciado para ${guestCount} personas.`);
        }, 50);
      } catch (error) {
        console.error('Error al abrir mesa:', error);
        showToast.fallo('abrir la mesa', error);
      }
    } else if (action === 'cuenta') {
      const activeComanda = await findComandaActiva(mesa.id);

      if (!activeComanda) {
        showToast.warning('No hay comanda activa', `${mesa.nombre} no tiene una comanda para pedir la cuenta.`);
        return;
      }

      await updateRxComanda(activeComanda.id, {
        estado: 'cuenta',
        confirmada: true,
      });
      showToast.success('Cuenta solicitada', `${mesa.nombre} quedó marcada para cobro.`);
    } else if (action === 'reabrir') {
      const comandaCuenta = await findComandaActiva(mesa.id, 'cuenta');

      if (comandaCuenta) {
        await updateRxComanda(comandaCuenta.id, {
          estado: 'pendiente',
        });
      }
    } else if (action === 'cobrar') {
      openConfirm(
        'Cerrar comanda',
        '¿Cerrar comanda e imprimir precuenta? Este cierre es operativo y la factura se emite en el sistema contable.',
        async () => {
          const activeComanda = await findComandaActiva(mesa.id);

          if (!activeComanda) {
            showToast.warning('No hay comanda activa para cerrar');
            return;
          }

          showToast.success('Precuenta enviada', `Imprimiendo precuenta de ${mesa.nombre}...`);

          await updateRxComanda(activeComanda.id, {
            estado: 'cerrado',
            mesa_nombre: activeComanda.mesa_nombre || mesa.nombre,
          });

          await liberarMesaSiSinOperativas(mesa.id);

          if (setCheckoutView) setCheckoutView(false);
          onComplete?.('mapa');
          setTimeout(() => {
            showToast.success('Cierre operativo completado', `${mesa.nombre} quedó lista para conciliación en Órdenes.`);
          }, 50);
        }
      );
    } else if (action === 'cerrar_vacia') {
      // Mesa abierta sin pedido (el cliente se fue): no hay nada que anular. La
      // comanda vacía se borra en lugar de quedar como anulada, para que no se
      // acumulen comandas vacías en los listados. El botón solo se ofrece
      // cuando no hay ningún ítem vivo; si quedan ítems anulados, esa
      // historia se conserva y la comanda se anula con motivo.
      const rxDb = await getVerticalRxDb();
      const comandas = await findMesaComandas(mesa.id);
      const ids = comandas.map((c: any) => c.id);
      const [items, pagos, ventas] = ids.length > 0
        ? await Promise.all([
            rxDb.comanda_items.find({ selector: { comanda_id: { $in: ids }, _deleted: { $ne: true } } }).exec(),
            rxDb.pagos.find({ selector: { comanda_id: { $in: ids }, _deleted: { $ne: true } } }).exec(),
            rxDb.ventas.find({ selector: { comanda_id: { $in: ids }, _deleted: { $ne: true } } }).exec(),
          ])
        : [[], [], []];
      const hayProductos = items.some((i: any) => !i.anulado && (i.cantidad || 0) > 0);
      if (hayProductos || pagos.length > 0 || ventas.length > 0) {
        // El botón «Cancelar» se ofrece cuando la comanda que se ve no tiene productos, pero la mesa puede tener algo que no se ve
        // (otra comanda abierta, un cobro o una venta). En vez de dejar un callejón sin salida, se dice qué hay y se abre la anulación.
        const que = [
          hayProductos && 'productos',
          pagos.length > 0 && 'cobros',
          ventas.length > 0 && 'una venta',
        ].filter(Boolean).join(', ');
        showToast.warning('No se puede cerrar vacía', `La mesa tiene ${que}${comandas.length > 1 ? ` en ${comandas.length} comandas` : ''}. Anúlala con un motivo.`);
        await handleTableAction(mesa, 'cancelar', onComplete, setCheckoutView);
        return;
      }
      if (items.length > 0) {
        openPrompt({
          title: `Cerrar ${mesa.nombre}`,
          label: 'Motivo de la anulación',
          placeholder: 'Escriba el motivo aquí (ej: se anularon todos los productos...)',
          required: true,
          onConfirm: async (motivo) => {
            for (const comanda of comandas) {
              await updateRxComanda((comanda as any).id, {
                estado: 'anulada',
                mesa_nombre: (comanda as any).mesa_nombre || mesa.nombre,
                motivo_anulacion: motivo.trim(),
                anulada_por: quienAnula,
                anulada_at: new Date().toISOString(),
              });
            }
            await updateRxMesa(mesa.id, { estado: 'libre' });
            onComplete?.('mapa');
            showToast.success('Mesa cerrada', `${mesa.nombre} quedó libre.`);
          }
        });
        return;
      }
      // Confirmación: cerrar una mesa vacía la libera para todos los dispositivos y no deja la comanda en el historial. Se vuelve a
      // comprobar que siga vacía al confirmar: otro dispositivo pudo añadir productos mientras el diálogo estaba abierto.
      openConfirm(
        `Cerrar ${mesa.nombre} vacía`,
        `${mesa.nombre} no tiene productos. Se cerrará y quedará libre en todos los dispositivos.`,
        async () => {
          const vigentes = await findMesaComandas(mesa.id);
          const idsVigentes = vigentes.map((c: any) => c.id);
          const itemsAhora = idsVigentes.length > 0
            ? await rxDb.comanda_items.find({ selector: { comanda_id: { $in: idsVigentes }, _deleted: { $ne: true } } }).exec()
            : [];
          if (itemsAhora.some((i: any) => !i.anulado && (i.cantidad || 0) > 0)) {
            showToast.warning('No se cerró la mesa', 'Alguien añadió productos mientras tanto.');
            return;
          }
          const now = new Date().toISOString();
          for (const comanda of vigentes) {
            await (comanda as any).update({ $set: { _deleted: true, anulada_por: quienAnula, anulada_at: now, updated_at: now, _modified: now } });
          }
          await updateRxMesa(mesa.id, { estado: 'libre' });
          onComplete?.('mapa');
          showToast.success('Mesa cerrada', `${mesa.nombre} quedó libre.`);
        }
      );
    } else if (action === 'cancelar') {
      const activeComandas = await findMesaComandas(mesa.id);

      if (activeComandas.length === 0) {
        onComplete?.('mapa');
        showToast.success('Mesa liberada', `${mesa.nombre} se liberó (no tenía comanda activa).`);
        return;
      }

      // Mesa Múltiple: anular actúa solo sobre la subcomanda activa; la mesa
      // sigue abierta mientras queden otras.
      if (esMesaMultiple(activeComandas as any[])) {
        const sub = pickComandaActiva(activeComandas as any[], activeSubcomandaId) as any;
        const anularSub = async (motivo: string) => {
          await updateRxComanda(sub.id, {
            estado: 'anulada',
            mesa_nombre: sub.mesa_nombre || mesa.nombre,
            motivo_anulacion: motivo.trim(),
                anulada_por: quienAnula,
                anulada_at: new Date().toISOString(),
          });
          await liberarMesaSiSinOperativas(mesa.id);
          const quedan = await findMesaComandas(mesa.id);
          if (quedan.length === 0) onComplete?.('mapa');
          else setActiveSubcomandaId((quedan[0] as any).id);
          showToast.success('Subcomanda anulada', `Se anuló "${sub.subcomanda_nombre}".`);
        };

        openPrompt({
          title: `Anular "${sub.subcomanda_nombre}"`,
          label: 'Motivo de la anulación',
          placeholder: 'Escriba el motivo aquí (ej: error en pedido, cliente se retiró...)',
          required: true,
          onConfirm: anularSub,
        });
        return;
      }

      openPrompt({
        title: 'Anular Mesa',
        label: 'Motivo de la anulación',
        placeholder: 'Escriba el motivo aquí (ej: error en pedido, cliente se retiró...)',
        required: true,
        onConfirm: async (motivo) => {
          for (const comanda of activeComandas) {
            await updateRxComanda((comanda as any).id, {
              estado: 'anulada',
              mesa_nombre: (comanda as any).mesa_nombre || mesa.nombre,
              motivo_anulacion: motivo.trim(),
                anulada_por: quienAnula,
                anulada_at: new Date().toISOString(),
            });
          }
          await updateRxMesa(mesa.id, { estado: 'libre' });
          onComplete?.('mapa');

          showToast.success('Mesa anulada', `${nombreMesaCompleto(mesa.nombre)} quedó libre; la orden se anuló.`);
        }
      });
    }
  };

  return { handleTableAction, crearSubcomanda, activarMesaMultiple };
}
