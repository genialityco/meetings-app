// Motor compartido de selección de horario/mesa y confirmación de reuniones.
// Usado tanto por useDashboardData.ts (dashboard principal) como por
// useCompanyData.ts (CompanyLanding / Mi empresa), para no duplicar la lógica
// de disponibilidad, locks y notificaciones en dos hooks distintos.
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  runTransaction,
  addDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
} from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { db, storage } from "../../firebase/firebaseConfig";
import { AgendaSlot, Assistant, EventPolicies, MeetingContext } from "./types";
import { sendWhatsAppMessage as sendWhatsAppAPI } from "../../utils/whatsappService";
import type { WaTrackingContext } from "../../utils/waTracking";
import { buildAccessLink } from "../../utils/accessLink";
import { buildAgendaLink } from "../../utils/agendaLink";
import { showNotification } from "@mantine/notifications";
import { normalizeTipoAsistente, isVendedor, canDiscoverAttendee } from "../../utils/attendeeRole";

export function parseISODate(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Nombre real de la mesa (ej. "Expositor 1") si el evento tiene tableNames configurados; si no, "Mesa N". */
export function getTableLabel(tableNumber: string | number | undefined, tableNames?: string[]): string {
  if (tableNumber === undefined || tableNumber === null || tableNumber === "") return "";
  const idx = Number(tableNumber) - 1;
  const name = tableNames && idx >= 0 ? tableNames[idx] : undefined;
  return name || `Mesa ${tableNumber}`;
}

// ---- CRUD de productos, compartido entre useDashboardData.ts y useCompanyData.ts
// (así "Mis productos", "Mi empresa" y CompanyLanding editan por igual, sin
// duplicar la lógica de subida de imagen / escritura en Firestore) ----

export interface ProductPayload {
  title: string;
  description: string;
  category?: string;
  imageFile?: File | null;
}

async function uploadProductImage(
  eventId: string,
  ownerUserId: string,
  productId: string,
  file: File,
) {
  const storageRef = ref(
    storage,
    `eventProducts/${eventId}/${ownerUserId}/${productId}/${file.name}`,
  );
  await uploadBytes(storageRef, file);
  return await getDownloadURL(storageRef);
}

export async function createProductDoc(params: {
  eventId: string;
  uid: string;
  ownerData: any;
  payload: ProductPayload;
}): Promise<string> {
  const { eventId, uid, ownerData, payload } = params;
  const owner = ownerData || {};
  const base: any = {
    eventId,
    ownerUserId: uid,
    ownerName: owner.nombre || owner.name || "",
    ownerCompany: owner.empresa || owner.company || "",
    ownerPhone: owner.telefono || owner.contacto?.telefono || null,
    companyId: owner.companyId || null,
    title: payload.title.trim(),
    description: payload.description.trim(),
    category: payload.category?.trim() || "",
    imageUrl: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const docRef = await addDoc(collection(db, "events", eventId, "products"), base);

  if (payload.imageFile) {
    const url = await uploadProductImage(eventId, uid, docRef.id, payload.imageFile);
    await updateDoc(docRef, { imageUrl: url, updatedAt: serverTimestamp() });
  }

  return docRef.id;
}

export async function updateProductDoc(params: {
  eventId: string;
  uid: string;
  productId: string;
  payload: ProductPayload;
}): Promise<void> {
  const { eventId, uid, productId, payload } = params;
  const pRef = doc(db, "events", eventId, "products", productId);
  const patch: any = {
    title: payload.title.trim(),
    description: payload.description.trim(),
    category: payload.category?.trim() || "",
    updatedAt: serverTimestamp(),
  };

  if (payload.imageFile) {
    patch.imageUrl = await uploadProductImage(eventId, uid, productId, payload.imageFile);
  }

  await updateDoc(pRef, patch);
}

export async function deleteProductDoc(params: {
  eventId: string;
  productId: string;
}): Promise<void> {
  const { eventId, productId } = params;
  await deleteDoc(doc(db, "events", eventId, "products", productId));
}

/**
 * Cuenta cuántas reuniones (pendientes o aceptadas, sin contar rechazadas/canceladas)
 * ya existen entre `userId` y un contacto — ya sea la misma persona (`contactId`) o
 * cualquier otro representante de la misma empresa (`contactCompanyId`), para hacer
 * cumplir la política "maxMeetingsPerContact" (límite de reuniones por contacto).
 */
export async function countMeetingsWithContact(params: {
  eventId: string;
  userId: string;
  contactId: string;
  contactCompanyId?: string | null;
}): Promise<number> {
  const { eventId, userId, contactId, contactCompanyId } = params;

  let companyMemberIds: Set<string> | null = null;
  if (contactCompanyId) {
    const byCompanyId = await getDocs(
      query(collection(db, "users"), where("eventId", "==", eventId), where("companyId", "==", contactCompanyId)),
    );
    companyMemberIds = new Set<string>(byCompanyId.docs.map((d) => d.id));
  }

  const meetingsSnap = await getDocs(
    query(collection(db, "events", eventId, "meetings"), where("participants", "array-contains", userId)),
  );

  let count = 0;
  meetingsSnap.docs.forEach((d) => {
    const m = d.data() as any;
    if (m.status === "rejected" || m.status === "cancelled" || m.status === "taken") return;
    const otherId = m.requesterId === userId ? m.receiverId : m.requesterId;
    if (otherId === contactId) {
      count++;
      return;
    }
    if (companyMemberIds?.has(otherId)) count++;
  });

  return count;
}

/**
 * Cuenta las reuniones activas (pendientes o aceptadas, sin contar rechazadas/
 * canceladas) donde `userId` es el SOLICITANTE — usado por la política
 * "maxMeetingsPerRole" para limitar cuántas reuniones puede pedir un rol (ej.
 * comprador) sin afectar al que recibe. Si se pasa `date`, solo cuenta las
 * reuniones cuyo `meetingDate` coincide (para el alcance "day"); las
 * solicitudes "pending" sin fecha resuelta aún no cuentan en ese caso.
 */
export async function countMeetingsAsRequester(params: {
  eventId: string;
  userId: string;
  date?: string | null;
}): Promise<number> {
  const { eventId, userId, date } = params;
  const meetingsSnap = await getDocs(
    query(collection(db, "events", eventId, "meetings"), where("requesterId", "==", userId)),
  );

  let count = 0;
  meetingsSnap.docs.forEach((d) => {
    const m = d.data() as any;
    if (m.status === "rejected" || m.status === "cancelled" || m.status === "taken") return;
    if (date && m.meetingDate !== date) return;
    count++;
  });

  return count;
}

/**
 * Valida la política "maxMeetingsPerRole": límite de reuniones que el usuario
 * actual puede SOLICITAR según su rol (comprador/vendedor). Solo aplica con
 * roleMode "buyer_seller" y un límite configurado para ese rol; el límite se
 * lee en vivo de `policies` en cada llamada, así que si el admin lo cambia
 * durante el evento la siguiente solicitud ya valida contra el nuevo valor.
 * `date` solo se usa cuando el alcance configurado es "day"; si se omite y el
 * alcance es "day", el chequeo se salta (la fecha aún no se conoce, como en
 * el flujo clásico de solicitud pendiente) — por eso quien llama a esta
 * función debe volver a invocarla con la fecha ya resuelta justo antes de
 * confirmar la reunión (ver confirmSendMeetingRequestWithSlot en ambos hooks).
 */
export async function checkRoleMeetingLimit(params: {
  eventId: string;
  userId: string;
  policies: EventPolicies;
  myTipoAsistente: unknown;
  date?: string | null;
}): Promise<boolean> {
  const { eventId, userId, policies, myTipoAsistente, date } = params;
  if (policies.roleMode !== "buyer_seller" || !policies.maxMeetingsPerRole) {
    return true;
  }

  const myRole = normalizeTipoAsistente(myTipoAsistente);
  const limit =
    myRole === "comprador"
      ? policies.maxMeetingsPerRole.comprador
      : myRole === "vendedor"
        ? policies.maxMeetingsPerRole.vendedor
        : null;

  if (!limit) return true;

  const scopedByDay = policies.maxMeetingsPerRoleScope === "day";
  if (scopedByDay && !date) return true;

  const count = await countMeetingsAsRequester({
    eventId,
    userId,
    date: scopedByDay ? date : null,
  });

  if (count >= limit) {
    showNotification({
      title: "Límite de reuniones alcanzado",
      message: scopedByDay
        ? `Ya alcanzaste el máximo de ${limit} solicitud(es) de reunión para este día.`
        : `Ya alcanzaste el máximo de ${limit} solicitud(es) de reunión para este evento.`,
      color: "red",
    });
    return false;
  }
  return true;
}

export function slotOverlapsBreakBlock(
  slotStart: string,
  meetingDuration: number,
  breakBlocks: { start: string; end: string }[] = [],
) {
  const [h, m] = slotStart.split(":").map(Number);
  const slotStartMin = h * 60 + m;
  const slotEndMin = slotStartMin + meetingDuration;

  return breakBlocks.some((block) => {
    const [sh, sm] = block.start.split(":").map(Number);
    const [eh, em] = block.end.split(":").map(Number);
    const blockStartMin = sh * 60 + sm;
    const blockEndMin = eh * 60 + em;
    return (
      (slotStartMin >= blockStartMin && slotStartMin < blockEndMin) ||
      (slotEndMin > blockStartMin && slotEndMin <= blockEndMin) ||
      (slotStartMin <= blockStartMin && slotEndMin >= blockEndMin)
    );
  });
}

export async function sendSms(text: string, phone: string, apiVersion: "v1" | "v2" = "v1") {
  // La API v2 no tiene un endpoint genérico de "enviar texto libre": sendWhatsAppMessage
  // con apiVersion "v2" siempre pega contra /api/send-meeting-request (la plantilla de
  // "nueva solicitud de reunión"), sin importar el contenido de `message`. Usar sendSms
  // aquí para avisos de confirmación/reagendado terminaba mandando, además del mensaje
  // correcto, un WhatsApp de "solicitud de reunión" de más. En v2 este aviso corto se
  // omite — el mensaje completo y correcto ya lo manda sendMeetingAcceptedWhatsapp con
  // el endpoint de confirmación real.
  if (apiVersion === "v2") return;
  await sendWhatsAppAPI({
    apiVersion,
    phone,
    message: text,
  });
}

export async function sendMeetingAcceptedWhatsapp(
  toPhone: string,
  otherParticipant: Assistant,
  meetingInfo: { timeSlot?: string; tableAssigned?: string; meetingDate?: string },
  eventName?: string,
  acceptedByName?: string,
  whatsappApiVersion: "v1" | "v2" = "v1",
  requesterData?: any,
  fallbackInfo?: { enabled: boolean; email: string; subject: string; logoUrl?: string },
  /** Registro del envío v2 en events/{eventId}/waMessages (destinatario + reunión) */
  tracking?: WaTrackingContext
) {
  if (!toPhone) return;
  const phone = toPhone.replace(/[^\d]/g, "");

  // Si es API v2, usar el endpoint de confirmación
  if (whatsappApiVersion === "v2") {
    const { sendMeetingConfirmation } = await import("../../utils/whatsappService");

    let dateStr = "";
    if (meetingInfo.meetingDate) {
      const [year, month, day] = meetingInfo.meetingDate.split("-").map(Number);
      const date = new Date(year, month - 1, day);
      dateStr = date.toLocaleDateString("es-ES", {
        weekday: "long",
        day: "numeric",
        month: "long",
      });
    }

    const schedule = dateStr
      ? `${dateStr} - ${meetingInfo.timeSlot || ""}`
      : meetingInfo.timeSlot || "";

    await sendMeetingConfirmation({
      phone,
      eventName: eventName || "Evento",
      acceptedBy: acceptedByName || "El participante",
      meetingWith: otherParticipant?.nombre || "Participante",
      company: otherParticipant?.empresa || "Empresa",
      schedule,
      table: meetingInfo.tableAssigned || "N/A",
      counterpartPhone: otherParticipant?.telefono || "",
      counterpartEmail: otherParticipant?.correo || "",
      meetingDate: meetingInfo.meetingDate,
      fallbackInfo,
      tracking,
    });

    return;
  }

  // API v1: usar el método anterior
  let dateStr = "";
  if (meetingInfo.meetingDate) {
    const [year, month, day] = meetingInfo.meetingDate.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    dateStr = date.toLocaleDateString("es-ES", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
  }

  const eventLine = eventName ? `📌 *Evento:* ${eventName}\n` : "";
  const acceptedLine = acceptedByName
    ? `✅ *${acceptedByName}* ha aceptado la reunión.\n\n`
    : "";
  const dateLine = dateStr ? `📅 *Día:* ${dateStr}\n` : "";
  const phoneLine = otherParticipant?.telefono ? `📞 *Teléfono:* ${otherParticipant.telefono}\n` : "";
  const emailLine = otherParticipant?.correo ? `📧 *Correo:* ${otherParticipant.correo}\n` : "";
  // Link de acceso directo de quien recibe el mensaje, abierto en su Agenda
  const agendaLine =
    tracking?.eventId && tracking?.userId
      ? `\n📲 *Ver mi agenda:*\n${buildAccessLink(tracking.eventId, tracking.userId)}${buildAgendaLink(tracking.eventId, {
          id: tracking.meetingId || undefined,
          meetingDate: meetingInfo.meetingDate,
        }).replace(/^[^?]*/, "")}\n`
      : "";

  const message =
    `🤝 *¡Reunión confirmada!*\n\n` +
    eventLine +
    acceptedLine +
    `👤 *Con:* ${otherParticipant?.nombre || ""}\n` +
    `🏢 *Empresa:* ${otherParticipant?.empresa || ""}\n` +
    phoneLine +
    emailLine +
    dateLine +
    `🕐 *Horario:* ${meetingInfo.timeSlot || ""}\n` +
    `🪑 *Mesa:* ${meetingInfo.tableAssigned || ""}\n` +
    agendaLine +
    `\n¡Te esperamos!`;

  await sendWhatsAppAPI({
    apiVersion: whatsappApiVersion,
    phone,
    message,
    fallbackInfo,
    metadata: {
      eventName: eventName || "Evento",
      requesterName: requesterData?.nombre || otherParticipant?.nombre || "",
      requesterCompany: requesterData?.empresa || otherParticipant?.empresa || "",
      requesterPosition: requesterData?.cargo || "",
      requesterEmail: requesterData?.correo || "",
      requesterPhone: requesterData?.telefono || "",
    },
  });
}

export interface ComputeAvailableSlotsParams {
  eventId: string;
  eventConfig: any;
  policies: EventPolicies;
  requesterId: string;
  receiverId: string;
  selectedDate?: string;
  /** Mesa fija de la empresa del receptor (o null/undefined si no tiene). Ya resuelta por el caller. */
  receiverFixedTable?: string | null;
  /** Uids de TODOS los representantes de la empresa del receptor, cuando esa
   *  empresa tiene "agenda compartida" activa (`companies/{nit}.sharedAgenda`) —
   *  una reunión aceptada de cualquiera de ellos bloquea el horario para todo
   *  el grupo. Ya resuelto por el caller; si se omite se usa solo [receiverId]. */
  receiverGroupIds?: string[];
}

export interface ComputeAvailableSlotsResult {
  slots: AgendaSlot[];
  eventDayISO: string;
}

/**
 * Calcula los slots de agenda disponibles para una pareja requester/receiver,
 * respetando reuniones aceptadas, slots bloqueados, bloques de descanso, horas
 * pasadas y mesa fija. No escribe estado de React: el caller decide qué hacer
 * con el resultado.
 */
export async function computeAvailableSlots(
  params: ComputeAvailableSlotsParams,
): Promise<ComputeAvailableSlotsResult> {
  const { eventId, eventConfig, requesterId, receiverId, selectedDate, receiverFixedTable, receiverGroupIds } = params;

  const groupIds = receiverGroupIds && receiverGroupIds.length > 0 ? receiverGroupIds : [receiverId];
  const occupancyParticipants = Array.from(new Set([requesterId, ...groupIds]));

  // Soporte multi-día: usar eventDates si existe, sino eventDate
  const eventDates = eventConfig.eventDates || [eventConfig.eventDate];
  const eventDayISO = selectedDate || eventDates[0];

  const eventDate = parseISODate(eventDayISO);

  // Obtener configuración específica del día (si existe)
  const dayConfig = eventConfig.dailyConfig?.[eventDayISO] || {
    startTime: eventConfig.startTime,
    endTime: eventConfig.endTime,
    breakBlocks: eventConfig.breakBlocks || [],
  };

  // Para saber si el evento es hoy y así bloquear horas pasadas solo en ese caso
  const today = new Date();
  const todayMid = new Date(today);
  todayMid.setHours(0, 0, 0, 0);
  const eventMid = new Date(eventDate);
  eventMid.setHours(0, 0, 0, 0);
  const isEventToday = todayMid.getTime() === eventMid.getTime();
  const now = new Date();

  // Las cuatro lecturas (reuniones aceptadas del día, agenda libre del día y slots
  // bloqueados de ambos) son independientes: se piden en paralelo en vez de una tras
  // otra, que en móvil sumaba varios cientos de ms por consulta.
  const accPromise = getDocs(
    query(
      collection(db, "events", eventId, "meetings"),
      where("status", "==", "accepted"),
      where("participants", "array-contains-any", occupancyParticipants),
      where("meetingDate", "==", eventDayISO),
    ),
  ).catch(() =>
    getDocs(
      query(
        collection(db, "events", eventId, "meetings"),
        where("status", "==", "accepted"),
        where("participants", "array-contains-any", occupancyParticipants),
      ),
    ),
  );

  // Agenda de slots disponibles - FILTRAR POR FECHA
  const agendaPromise = getDocs(
    query(
      collection(db, "events", eventId, "agenda"),
      where("available", "==", true),
      where("date", "==", eventDayISO),
      orderBy("startTime"),
    ),
  );

  // Slots bloqueados del solicitante y del receptor
  const blockedReqPromise = getDocs(
    query(
      collection(db, "users", requesterId, "blockedSlots"),
      where("eventId", "==", eventId),
      where("date", "==", eventDayISO)
    )
  );
  const blockedRecPromise = getDocs(
    query(
      collection(db, "users", receiverId, "blockedSlots"),
      where("eventId", "==", eventId),
      where("date", "==", eventDayISO)
    )
  );

  const [accSn, agSn, blockedSlotsRequester, blockedSlotsReceiver] = await Promise.all([
    accPromise,
    agendaPromise,
    blockedReqPromise,
    blockedRecPromise,
  ]);

  const occupiedRanges = accSn.docs
    .map((d) => d.data().timeSlot as string | undefined)
    .filter(Boolean)
    .map((ts) => {
      const [s, e] = ts!.split(" - ");
      const [sh, sm] = s.split(":").map(Number);
      const [eh, em] = e.split(":").map(Number);
      return { start: sh * 60 + sm, end: eh * 60 + em };
    });

  const blockedTimes = new Set<string>();
  blockedSlotsRequester.docs.forEach((d) => {
    const data = d.data();
    blockedTimes.add(data.startTime);
  });
  blockedSlotsReceiver.docs.forEach((d) => {
    const data = d.data();
    blockedTimes.add(data.startTime);
  });

  const filtered = agSn.docs
    .map((d) => ({ id: d.id, ...(d.data() as Omit<AgendaSlot, "id">) }))
    .filter((slot) => {
      if (slot.date && slot.date !== eventDayISO) return false;
      // Bloqueado como descanso desde el panel de agenda: nunca se ofrece, aunque
      // algún flujo lo haya dejado con available: true
      if (slot.isBreak) return false;
      if (blockedTimes.has(slot.startTime)) return false;

      const [h, m] = slot.startTime.split(":").map(Number);
      const slotDateTime = new Date(eventDate);
      slotDateTime.setHours(h, m, 0, 0);

      if (isEventToday && slotDateTime <= now) return false;

      if (
        slotOverlapsBreakBlock(
          slot.startTime,
          eventConfig.meetingDuration,
          dayConfig.breakBlocks,
        )
      )
        return false;

      const slotStart = h * 60 + m;
      const slotEnd = slotStart + eventConfig.meetingDuration;
      if (occupiedRanges.some((r) => slotStart < r.end && slotEnd > r.start)) return false;

      return true;
    });

  // Filtro adicional: si el receptor (o su empresa) tiene mesa fija asignada,
  // solo se muestran/asignan slots de esa mesa — sin importar el tableMode
  // global, para que convivan asistentes fijos y de pool en el mismo evento.
  let finalSlots = filtered;
  if (receiverFixedTable) {
    finalSlots = filtered.filter((slot) => String(slot.tableNumber) === receiverFixedTable);
  }

  // Si no hay slots libres y la política de standby está activa, incluir slots ocupados por reuniones en standby
  if (finalSlots.length === 0 && eventConfig?.policies?.standbyCheckInRequired) {
    const standbySnap = await getDocs(
      query(
        collection(db, "events", eventId, "meetings"),
        where("status", "==", "accepted"),
        where("checkInStatus", "==", "standby")
      )
    );
    const standbySlotIds = new Set(standbySnap.docs.map((d) => d.data().slotId).filter(Boolean));
    const allAgendaSnap = await getDocs(
      query(
        collection(db, "events", eventId, "agenda"),
        where("date", "==", eventDayISO),
        orderBy("startTime")
      )
    );
    const standbySlots = allAgendaSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((s: any) => standbySlotIds.has(s.id));
    return {
      slots: standbySlots.map((s: any) => ({ ...s, isStandbySlot: true })),
      eventDayISO,
    };
  }

  return { slots: finalSlots, eventDayISO };
}

export interface CreateConfirmedMeetingParams {
  eventId: string;
  eventConfig: any;
  requesterId: string;
  receiverId: string;
  slot: any;
  context?: MeetingContext;
  /** Ver `ComputeAvailableSlotsParams.receiverGroupIds` — cuando se pasa, se
   *  crea/valida un lock por cada representante del grupo (no solo receiverId)
   *  para que la reserva sea excluyente para toda la empresa, no solo para la
   *  persona puntual que recibe la reunión. */
  receiverGroupIds?: string[];
}

export interface CreateConfirmedMeetingResult {
  meetingId: string;
  eventDateISO: string;
}

/**
 * Crea una reunión ya "accepted" (sin paso de aceptar), reservando mesa+locks
 * en una sola transacción. No escribe nada en Firestore hasta que la
 * transacción confirma, así que si el usuario cancela el picker antes de
 * llegar aquí, no queda nada que limpiar.
 */
export async function createConfirmedMeeting(
  params: CreateConfirmedMeetingParams,
): Promise<CreateConfirmedMeetingResult> {
  const { eventId, eventConfig, requesterId, receiverId, slot, context, receiverGroupIds } = params;
  const groupIds = receiverGroupIds && receiverGroupIds.length > 0 ? receiverGroupIds : [receiverId];

  const hmToMinutes = (hm: string) => {
    const [h, m] = hm.split(":").map(Number);
    return h * 60 + m;
  };
  const lockId = (uid: string, dateISO: string, start: string, end: string) => {
    const d = String(dateISO || "").replace(/-/g, "");
    return `${eventId}_${uid}_${d}_${start}-${end}`;
  };

  const eventDateISO: string =
    slot.date ||
    eventConfig?.eventDates?.[0] ||
    String(eventConfig?.eventDate || "").trim() ||
    new Date().toISOString().slice(0, 10);

  const slotRef = doc(db, "events", eventId, "agenda", slot.id);

  const receiverSnap = await getDoc(doc(db, "users", receiverId));
  if (!receiverSnap.exists()) {
    throw new Error("Receiver not found");
  }

  // Si ya existe una solicitud "pending" entre este par (p. ej. creada antes de
  // que el solicitante terminara de elegir horario), se reutiliza ese mismo
  // documento en vez de crear una reunión duplicada — evita que quede una
  // "pending" huérfana (con su notificación de solicitud ya enviada) al lado
  // de una "accepted" nueva.
  let meetingRef = doc(collection(db, "events", eventId, "meetings"));
  try {
    const existingPendingSnap = await getDocs(
      query(
        collection(db, "events", eventId, "meetings"),
        where("requesterId", "==", requesterId),
        where("receiverId", "==", receiverId),
        where("status", "==", "pending"),
      ),
    );
    if (!existingPendingSnap.empty) {
      meetingRef = existingPendingSnap.docs[0].ref;
    }
  } catch (e) {
    console.warn("No se pudo verificar solicitudes pendientes previas:", e);
  }

  // Pre-lee fuera de la transacción (reglas de Firestore restringen lectura de `users` dentro de tx)
  let reqCheckedIn = false;
  let recCheckedIn = false;
  const eventDocSnap = await getDoc(doc(db, "events", eventId));
  const standbyRequired = eventDocSnap.exists()
    ? eventDocSnap.data()?.config?.policies?.standbyCheckInRequired === true
    : false;
  if (standbyRequired) {
    const [reqUserSnap, recUserSnap] = await Promise.all([
      getDoc(doc(db, "users", requesterId)),
      getDoc(doc(db, "users", receiverId)),
    ]);
    reqCheckedIn = reqUserSnap.exists() ? !!reqUserSnap.data()?.checkIns?.[eventDateISO] : false;
    recCheckedIn = recUserSnap.exists() ? !!recUserSnap.data()?.checkIns?.[eventDateISO] : false;
  }

  await runTransaction(db, async (tx) => {
    const sSnap = await tx.get(slotRef);
    if (!sSnap.exists()) throw new Error("Slot no encontrado");
    const sData = sSnap.data() as any;
    if (sData.available !== true) throw new Error("El slot ya está ocupado");

    const start = slot.startTime;
    const end = slot.endTime;

    const reqLockRef = doc(db, "locks", lockId(requesterId, eventDateISO, start, end));
    const recLockRefs = groupIds.map((gid) => doc(db, "locks", lockId(gid, eventDateISO, start, end)));

    const reqLockSnap = await tx.get(reqLockRef);
    const recLockSnaps = await Promise.all(recLockRefs.map((ref) => tx.get(ref)));

    if (reqLockSnap.exists()) throw new Error("Requester already has a meeting in this time slot");
    if (recLockSnaps.some((s) => s.exists())) throw new Error("Receiver already has a meeting in this time slot");

    tx.set(reqLockRef, {
      eventId,
      userId: requesterId,
      meetingId: meetingRef.id,
      date: eventDateISO,
      start,
      end,
      createdAt: new Date(),
    });
    recLockRefs.forEach((ref, i) => {
      tx.set(ref, {
        eventId,
        userId: groupIds[i],
        meetingId: meetingRef.id,
        date: eventDateISO,
        start,
        end,
        createdAt: new Date(),
      });
    });

    const meetingData: any = {
      eventId,
      requesterId,
      receiverId,
      status: "accepted",
      createdAt: new Date(),
      participants: [requesterId, receiverId],
      timeSlot: `${start} - ${end}`,
      tableAssigned: String(slot.tableNumber),
      meetingDate: eventDateISO,
      startMinutes: hmToMinutes(start),
      endMinutes: hmToMinutes(end),
      slotId: slot.id,
      lockIds: [reqLockRef.id, ...recLockRefs.map((r) => r.id)],
      updatedAt: new Date(),
      checkInStatus: standbyRequired ? (reqCheckedIn && recCheckedIn ? "ready" : "standby") : "ready",
    };
    if (context?.productId) meetingData.productId = context.productId;
    if (context?.companyId) meetingData.companyId = context.companyId;
    if (context?.contextNote) meetingData.contextNote = context.contextNote;
    if (context?.spotlightId) meetingData.spotlightId = context.spotlightId;

    tx.set(meetingRef, meetingData);
    tx.update(slotRef, { available: false, meetingId: meetingRef.id });
  });

  // Si el slot elegido era un slot "standby", cancela la reunión que lo tenía en espera
  if (slot.isStandbySlot) {
    const standbySnap = await getDocs(
      query(
        collection(db, "events", eventId, "meetings"),
        where("status", "==", "accepted"),
        where("checkInStatus", "==", "standby"),
        where("slotId", "==", slot.id)
      )
    );
    for (const d of standbySnap.docs) {
      await updateDoc(d.ref, { status: "cancelled" });
    }
  }

  return { meetingId: meetingRef.id, eventDateISO };
}

export interface NotifyMeetingConfirmedParams {
  /** Para registrar los WhatsApp enviados (waMessages); opcional */
  eventId?: string;
  meetingId?: string;
  requesterId: string;
  receiverId: string;
  slot: any;
  eventDateISO: string;
  isEdit: boolean;
  policies: EventPolicies;
  eventName?: string;
  /** Pasa `null` explícitamente para omitir la línea "X ha aceptado la reunión" (flujo instantáneo, nadie "aceptó"). */
  acceptedByName?: string | null;
  /** event.config.tableNames — para mostrar el nombre real de la mesa (ej. "Expositor 1") en vez del número */
  tableNames?: string[];
}

/** Notificaciones in-app + SMS + WhatsApp a ambos participantes tras confirmar una reunión. */
export async function notifyMeetingConfirmed(params: NotifyMeetingConfirmedParams) {
  const { eventId, meetingId, requesterId, receiverId, slot, eventDateISO, isEdit, policies, eventName, acceptedByName, tableNames } = params;
  const tableLabel = getTableLabel(slot.tableNumber, tableNames);

  const [reqSnap, recvSnap] = await Promise.all([
    getDoc(doc(db, "users", requesterId)),
    getDoc(doc(db, "users", receiverId)),
  ]);
  const requester = reqSnap.exists() ? (reqSnap.data() as Assistant) : null;
  const receiver = recvSnap.exists() ? (recvSnap.data() as Assistant) : null;

  let dateStr = "";
  if (eventDateISO) {
    const [year, month, day] = eventDateISO.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    dateStr = date.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
  }

  const notificationsBatch = isEdit
    ? [
        {
          userId: requesterId,
          title: "Reunión modificada",
          message: `Tu reunión con ${receiver?.nombre || ""} fue movida a ${dateStr ? `${dateStr}, ` : ""}${slot.startTime} (${tableLabel}).`,
          type: "meeting_modified" as const,
        },
        {
          userId: receiverId,
          title: "Reunión modificada",
          message: `Has cambiado la reunión con ${requester?.nombre || ""} a ${dateStr ? `${dateStr}, ` : ""}${slot.startTime} (${tableLabel}).`,
          type: "meeting_modified" as const,
        },
      ]
    : [
        {
          userId: requesterId,
          title: "Reunión aceptada",
          message: `Tu reunión con ${receiver?.nombre || ""} fue aceptada para ${dateStr ? `${dateStr}, ` : ""}${slot.startTime} en ${tableLabel}.`,
          type: "meeting_accepted" as const,
        },
        {
          userId: receiverId,
          title: "Reunión confirmada",
          message: `Has aceptado la reunión con ${requester?.nombre || ""} para ${dateStr ? `${dateStr}, ` : ""}${slot.startTime} en ${tableLabel}.`,
          type: "meeting_accepted" as const,
        },
      ];

  if (policies.dashboardNotificationsEnabled !== false) {
    for (const notif of notificationsBatch) {
      await addDoc(collection(db, "notifications"), {
        ...notif,
        timestamp: new Date(),
        read: false,
      });
    }
  }

  const whatsappApiVersion = policies.whatsappApiVersion || "v1";
  const smsMsg = isEdit
    ? `Tu reunión fue movida a ${slot.startTime} en ${tableLabel}.`
    : `Tu reunión fue aceptada para ${slot.startTime} en ${tableLabel}.`;

  const accepterName =
    acceptedByName === null ? "" : acceptedByName ?? (receiver?.nombre || requester?.nombre || "");
  const fallbackEnabled = policies.fallbackEmailOnWaFailure ?? false;

  if (policies.whatsappNotificationsEnabled !== false) {
    if (requester?.telefono) await sendSms(smsMsg, requester.telefono, whatsappApiVersion);
    if (receiver?.telefono) await sendSms(smsMsg, receiver.telefono, whatsappApiVersion);

    if (requester?.telefono) {
      await sendMeetingAcceptedWhatsapp(
        requester.telefono,
        receiver!,
        { timeSlot: `${slot.startTime} - ${slot.endTime}`, tableAssigned: tableLabel, meetingDate: eventDateISO },
        eventName,
        accepterName,
        whatsappApiVersion,
        requester,
        { enabled: fallbackEnabled, email: requester.correo || "", subject: `Confirmación de reunión - ${eventName}` },
        { eventId, userId: requesterId, meetingId }
      );
    }
    if (receiver?.telefono) {
      await sendMeetingAcceptedWhatsapp(
        receiver.telefono,
        requester!,
        { timeSlot: `${slot.startTime} - ${slot.endTime}`, tableAssigned: tableLabel, meetingDate: eventDateISO },
        eventName,
        accepterName,
        whatsappApiVersion,
        receiver,
        { enabled: fallbackEnabled, email: receiver?.correo || "", subject: `Confirmación de reunión - ${eventName}` },
        { eventId, userId: receiverId, meetingId }
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Solicitudes dirigidas a empresa / asesores (Etapa 1-2 del roadmap de
// empresas). Compartido entre useDashboardData.ts (CompaniesView) y
// useCompanyData.ts (CompanyLanding), para no volver a duplicar esta lógica.
// ────────────────────────────────────────────────────────────────────────────

/** Valida la política "maxMeetingsPerContact"; lanza (y muestra un aviso) si ya se alcanzó el límite. */
export async function checkContactMeetingLimit(params: {
  eventId: string;
  userId: string;
  receiverId: string;
  receiverData: any;
  limit?: number | null;
}): Promise<void> {
  const { eventId, userId, receiverId, receiverData, limit } = params;
  if (!limit) return;

  const receiverCompanyId = receiverData?.companyId || null;
  const count = await countMeetingsWithContact({
    eventId,
    userId,
    contactId: receiverId,
    contactCompanyId: receiverCompanyId,
  });

  if (count >= limit) {
    showNotification({
      title: "Límite de reuniones alcanzado",
      message: `Ya tienes ${count} reunión(es) con esta persona o empresa. El máximo permitido es ${limit}.`,
      color: "red",
    });
    throw new Error("Meeting limit reached");
  }
}

/**
 * Asesores de una empresa: cualquier persona asociada a ella (por companyId),
 * sin importar su tipoAsistente. No todas las empresas registran a su contacto
 * como "vendedor" (ej. solo tiene un comprador vinculado), y esa persona debe
 * poder seguir recibiendo/atendiendo solicitudes de reunión dirigidas a su empresa.
 *
 * Con `forRequester` se dejan solo los asesores con los que ESE solicitante puede
 * reunirse según discoveryMode (misma regla del directorio, canDiscoverAttendee):
 * p. ej. con "sellers_see_all" un comprador solo llega a los vendedores de la
 * empresa, nunca a un colega comprador registrado bajo el mismo NIT.
 */
export async function getCompanyAdvisors(
  eventId: string,
  companyNit: string,
  forRequester?: { tipo: unknown; discoveryMode?: string },
): Promise<Assistant[]> {
  const snap = await getDocs(
    query(collection(db, "users"), where("eventId", "==", eventId), where("companyId", "==", companyNit)),
  );
  const advisors = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as Assistant);
  if (!forRequester) return advisors;
  return advisors.filter((a) => canDiscoverAttendee(forRequester.discoveryMode, forRequester.tipo, a.tipoAsistente));
}

/** Rol (tipoAsistente) de un usuario, o "" si no existe / no tiene */
async function getUserTipo(userId: string): Promise<unknown> {
  const snap = await getDoc(doc(db, "users", userId));
  return snap.exists() ? snap.data()?.tipoAsistente : "";
}

/** Reuniones activas (pendientes o aceptadas) donde `userId` participa, para elegir al asesor de menor carga. */
export async function countActiveMeetingsForAdvisor(eventId: string, userId: string): Promise<number> {
  const snap = await getDocs(
    query(
      collection(db, "events", eventId, "meetings"),
      where("participants", "array-contains", userId),
      where("status", "in", ["pending", "accepted"]),
    ),
  );
  return snap.size;
}

/** Notifica (WhatsApp + notificación in-app) a los asesores de una empresa, excluyendo los uids indicados. */
export async function notifyCompanyAdvisors(params: {
  eventId: string;
  companyNit: string;
  excludeUids: string[];
  policies: EventPolicies;
  whatsappBuilder: (advisor: Assistant) => {
    phone: string;
    message: string;
    metadata?: any;
    fallbackInfo?: { enabled: boolean; email: string; subject: string; logoUrl?: string };
  } | null;
  dashboardNotif: { title: string; message: string; type: string };
  /** Nombre del evento para la plantilla de aviso (advisorNoticeTemplate) */
  eventName?: string;
  /** Si se indica, solo se notifica a los asesores con los que este rol puede reunirse */
  requesterTipo?: unknown;
  /** Reunión a la que se refiere el aviso (para el registro en waMessages) */
  meetingId?: string;
}): Promise<void> {
  const { eventId, companyNit, excludeUids, policies, whatsappBuilder, dashboardNotif, eventName, requesterTipo, meetingId } = params;
  const advisors = await getCompanyAdvisors(
    eventId,
    companyNit,
    requesterTipo !== undefined ? { tipo: requesterTipo, discoveryMode: policies.discoveryMode } : undefined,
  );
  const targets = advisors.filter((a) => !excludeUids.includes(a.id));

  const apiVersion = policies.whatsappApiVersion || "v1";
  const noticeTemplate = policies.advisorNoticeTemplate?.name ? policies.advisorNoticeTemplate : null;

  for (const advisor of targets) {
    try {
      if (policies.whatsappNotificationsEnabled !== false) {
        const built = whatsappBuilder(advisor);
        // En v2 todo sendWhatsAppAPI sale con la plantilla "solicitud_reunion" (ver
        // sendSms): un aviso informativo sin metadata llegaba como una solicitud vacía
        // ("Evento", "Asistente", "Compañia"…) con botones Aceptar/Cancelar que no
        // aplican. Solo la solicitud compartida a la empresa trae metadata real; los
        // avisos informativos van con la plantilla advisorNoticeTemplate y, si no hay
        // una configurada, quedan solo como notificación in-app.
        if (built?.phone && apiVersion === "v2" && !built.metadata) {
          if (noticeTemplate) {
            const { sendAdvisorNoticeTemplate } = await import("../../utils/whatsappService");
            const rawName = (advisor.nombre || "").trim();
            const company = advisor.empresa || (advisor as any).company_razonSocial || "";
            await sendAdvisorNoticeTemplate({
              phone: built.phone,
              templateName: noticeTemplate.name,
              language: noticeTemplate.language,
              // Los representantes genéricos (rep_<nit>) se llaman "Asistente": se saluda a la empresa
              name: !rawName || rawName.toLowerCase() === "asistente" ? company || "asesor" : rawName,
              eventName: eventName || "el evento",
              notice: built.message,
              buttonSuffix: `event/${eventId}?ingresar=1`,
              fallbackInfo: built.fallbackInfo,
              tracking: { eventId, userId: advisor.id, meetingId },
            });
          }
        } else if (built?.phone) {
          console.log(
            "[meetingSlotEngine] notifyCompanyAdvisors: enviando a asesor",
            advisor.id,
            "fallbackInfo:",
            built.fallbackInfo,
          );
          await sendWhatsAppAPI({
            apiVersion,
            phone: built.phone.replace(/[^\d]/g, ""),
            message: built.message,
            fallbackInfo: built.fallbackInfo,
            metadata: built.metadata,
            // En v2 con metadata es la plantilla de solicitud de reunión (solicitud compartida a la empresa)
            tracking: { eventId, userId: advisor.id, meetingId },
          });
        }
      }
      if (policies.dashboardNotificationsEnabled !== false) {
        await addDoc(collection(db, "notifications"), {
          userId: advisor.id,
          ...dashboardNotif,
          timestamp: new Date(),
          read: false,
        });
      }
    } catch (e) {
      // No bloquear el fan-out al resto de asesores por un fallo puntual.
    }
  }
}

export interface CreateMeetingRequestDocParams {
  eventId: string;
  requesterId: string;
  /** Si se pasa, la solicitud es directa a este asesor/persona (flujo individual). */
  advisorId?: string | null;
  /** Teléfono del asesor directo — requerido cuando se pasa `advisorId`. */
  advisorPhone?: string;
  /** Empresa a la que pertenece la solicitud. Requerido si no se pasa `advisorId`
   *  (solicitud compartida); opcional si se pasa (solo para el fan-out informativo). */
  companyNit?: string | null;
  context?: MeetingContext;
  policies: EventPolicies;
  eventName?: string;
  dashboardLogo?: string;
}

/** Solicitud bloqueada por una regla de negocio. Ya mostró su propia notificación
 *  (`handled`), así que la UI no debe sumar el error genérico "No se pudo enviar". */
export class MeetingRequestBlockedError extends Error {
  handled = true;
  constructor(public reason: "own_company" | "duplicate_pending" | "role_not_allowed", message: string) {
    super(message);
    this.name = "MeetingRequestBlockedError";
  }
}

export const normCompanyKey = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Empresas (claves normalizadas con normCompanyKey) con las que `requesterId` tiene una
 * solicitud pendiente, ya sea a la empresa o a cualquiera de sus representantes. Es la
 * versión para la UI de la regla 2 de assertMeetingRequestAllowed ("Solicitud enviada").
 * `lookupUser` resuelve el receptor para conocer su empresa cuando la reunión no la trae.
 */
export function buildPendingCompanyKeys(
  meetings: any[] | undefined,
  requesterId: string | undefined,
  lookupUser: (id: string) => any,
  groupByRazonSocial?: boolean,
): Set<string> {
  const keys = new Set<string>();
  if (!requesterId) return keys;
  (meetings || []).forEach((m: any) => {
    if (m.status !== "pending" || m.requesterId !== requesterId) return;
    if (m.companyId) keys.add(normCompanyKey(m.companyId));
    const receiver = m.receiverId ? lookupUser(m.receiverId) : null;
    if (receiver?.companyId) keys.add(normCompanyKey(receiver.companyId));
    if (groupByRazonSocial) {
      const razon = receiver?.company_razonSocial || receiver?.empresa;
      if (razon) keys.add(normCompanyKey(razon));
    }
  });
  keys.delete("");
  return keys;
}

/**
 * Reglas comunes a toda solicitud de reunión (dashboard, landing de empresa, chatbot...):
 * 1. Nadie puede solicitarse una reunión a sí mismo ni a un colega de su propia empresa.
 * 2. Un mismo solicitante no puede tener dos solicitudes pendientes con la misma empresa
 *    (sea a la empresa en general o a cualquiera de sus representantes). La regla es por
 *    solicitante: un colega del solicitante sí puede pedir su propia reunión.
 * Si no se cumple, muestra la notificación y lanza MeetingRequestBlockedError.
 */
export async function assertMeetingRequestAllowed(params: {
  eventId: string;
  requesterId: string;
  targetCompanyId?: string | null;
  receiverId?: string | null;
  checkDuplicates?: boolean;
  /** policies.discoveryMode: si se indica, valida que los roles puedan reunirse */
  discoveryMode?: string;
}): Promise<void> {
  const { eventId, requesterId, receiverId, checkDuplicates = true, discoveryMode } = params;
  const block = (reason: MeetingRequestBlockedError["reason"], title: string, message: string) => {
    showNotification({ title, message, color: "orange" });
    throw new MeetingRequestBlockedError(reason, message);
  };

  const companyOfUser = new Map<string, string>();
  const getUserCompany = async (userId: string): Promise<string> => {
    if (!companyOfUser.has(userId)) {
      const snap = await getDoc(doc(db, "users", userId));
      companyOfUser.set(userId, normCompanyKey(snap.exists() ? snap.data()?.companyId : ""));
    }
    return companyOfUser.get(userId)!;
  };

  if (receiverId && receiverId === requesterId) {
    block("own_company", "No permitido", "No puedes solicitarte una reunión a ti mismo.");
  }

  const myCompany = await getUserCompany(requesterId);
  const target =
    normCompanyKey(params.targetCompanyId) || (receiverId ? await getUserCompany(receiverId) : "");

  if (myCompany && target && myCompany === target) {
    block("own_company", "No permitido", "No puedes solicitar reuniones a tu propia empresa.");
  }

  // Roles: misma regla del directorio (canDiscoverAttendee). Ej. con "sellers_see_all"
  // un comprador solo puede reunirse con vendedores; un vendedor, con ambos.
  if (discoveryMode && discoveryMode !== "all") {
    const myTipo = await getUserTipo(requesterId);
    if (receiverId) {
      if (!canDiscoverAttendee(discoveryMode, myTipo, await getUserTipo(receiverId))) {
        block("role_not_allowed", "No permitido", "Tu perfil no puede agendar reuniones con este asistente.");
      }
    } else if (params.targetCompanyId) {
      const eligible = await getCompanyAdvisors(eventId, params.targetCompanyId, { tipo: myTipo, discoveryMode });
      if (eligible.length === 0) {
        block("role_not_allowed", "No permitido", "Esta empresa no tiene representantes con los que tu perfil pueda reunirse.");
      }
    }
  }

  if (!checkDuplicates) return;

  const pending = await getDocs(
    query(
      collection(db, "events", eventId, "meetings"),
      where("requesterId", "==", requesterId),
      where("status", "==", "pending"),
    ),
  );
  for (const m of pending.docs) {
    const d = m.data();
    // Sin empresa destino (persona sin empresa) se compara por receptor.
    const sameTarget = target
      ? (normCompanyKey(d.companyId) || (d.receiverId ? await getUserCompany(d.receiverId) : "")) === target
      : !!receiverId && d.receiverId === receiverId;
    if (sameTarget) {
      block(
        "duplicate_pending",
        "Solicitud ya enviada",
        "Ya tienes una solicitud pendiente con esta empresa. Espera a que la acepten antes de enviar otra.",
      );
    }
  }
}

/**
 * Crea una solicitud de reunión "pending" (modo con aceptación) y envía las
 * notificaciones correspondientes. Cubre ambos casos con la misma lógica:
 * - `advisorId` presente: solicitud directa a esa persona (flujo individual de
 *   siempre). Si además tiene `companyNit`, se notifica informativamente al
 *   resto de asesores de su empresa (Etapa 1).
 * - `advisorId` ausente: solicitud compartida dirigida a `companyNit`
 *   (`receiverId: null`), visible/reclamable por cualquiera de sus asesores.
 */
export async function createMeetingRequestDoc(
  params: CreateMeetingRequestDocParams,
): Promise<{ meetingId: string }> {
  const { eventId, requesterId, advisorId, advisorPhone, companyNit, context, policies, eventName, dashboardLogo } = params;
  const fallbackEnabled = policies.fallbackEmailOnWaFailure ?? false;

  if (!advisorId && !companyNit) {
    throw new Error("Se requiere advisorId o companyNit");
  }

  await assertMeetingRequestAllowed({
    eventId,
    requesterId,
    targetCompanyId: companyNit || context?.companyId || null,
    receiverId: advisorId || null,
    discoveryMode: policies.discoveryMode,
  });

  let receiverData: any = null;
  if (advisorId) {
    const receiverSnap = await getDoc(doc(db, "users", advisorId));
    if (!receiverSnap.exists()) throw new Error("Receiver not found");
    receiverData = receiverSnap.data();
  }

  // Con colleagueTakeoverEnabled toda solicitud a una persona con empresa queda ligada a
  // esa empresa (p. ej. las enviadas desde el Directorio, que no traen companyId), para
  // que sus compañeros reciban el aviso y puedan tomarla
  const effectiveCompanyNit =
    companyNit ||
    context?.companyId ||
    (policies.colleagueTakeoverEnabled ? receiverData?.companyId || null : null);

  const data: any = {
    eventId,
    requesterId,
    receiverId: advisorId || null,
    status: "pending",
    createdAt: new Date(),
    participants: advisorId ? [requesterId, advisorId] : [requesterId],
  };
  if (effectiveCompanyNit) data.companyId = effectiveCompanyNit;
  if (context?.productId) data.productId = context.productId;
  if (context?.contextNote) data.contextNote = context.contextNote;
  if (context?.spotlightId) data.spotlightId = context.spotlightId;

  const meetingDoc = await addDoc(collection(db, "events", eventId, "meetings"), data);
  const meetingId = meetingDoc.id;

  const requesterSnap = await getDoc(doc(db, "users", requesterId));
  const requester = requesterSnap.exists() ? requesterSnap.data() : null;
  const requesterName = (requester?.nombre || "").trim();
  const requesterCompany =
    requester?.company_razonSocial || requester?.empresa || requester?.razonSocial || "";

  const baseUrl = window.location.origin;
  const acceptUrl = `${baseUrl}/meeting-response/${eventId}/${meetingId}/accept`;
  const rejectUrl = `${baseUrl}/meeting-response/${eventId}/${meetingId}/reject`;
  const landingUrl = `${baseUrl}/event/${eventId}`;
  const acceptPath = `/meeting-response/${eventId}/${meetingId}/accept`;
  const rejectPath = `/meeting-response/${eventId}/${meetingId}/reject`;
  const whatsappApiVersion = policies.whatsappApiVersion || "v1";
  const contextLine = context?.contextNote ? `\n📋 *Mensaje:* ${context.contextNote}\n` : "";
  const eventLine = eventName ? `📌 *Evento:* ${eventName}\n\n` : "";

  if (advisorId) {
    // Solicitud directa: mensaje personal al asesor elegido (igual que solicitar a cualquier persona)
    const message =
      `📩 *Nueva solicitud de reunión*\n\n` +
      eventLine +
      `Has recibido una solicitud de reunión de:\n\n` +
      `👤 *Nombre:* ${requesterName}\n` +
      `🏢 *Empresa:* ${requesterCompany}\n` +
      `💼 *Cargo:* ${requester?.cargo || ""}\n` +
      `📧 *Correo:* ${requester?.correo || ""}\n` +
      `📞 *Teléfono:* ${requester?.telefono || ""}\n` +
      contextLine +
      `\n*Opciones:*\n` +
      `✅ *Aceptar:* \n${acceptUrl}\n\n` +
      `❌ *Rechazar:* \n${rejectUrl}\n\n` +
      `🔗 Ir al evento: \n${landingUrl}`;

    if (policies.whatsappNotificationsEnabled !== false && advisorPhone) {
      const fallbackInfo = {
        enabled: fallbackEnabled,
        email: receiverData?.correo || "",
        subject: `Nueva solicitud de reunión - ${eventName || "Evento"}`,
        logoUrl: dashboardLogo || "",
      };
      console.log(
        "[meetingSlotEngine] createMeetingRequestDoc (advisorId): fallbackInfo a enviar:",
        fallbackInfo,
      );
      await sendWhatsAppAPI({
        apiVersion: whatsappApiVersion,
        phone: advisorPhone.replace(/[^\d]/g, ""),
        message: whatsappApiVersion === "v2" ? (context?.contextNote || "Sin mensaje adicional") : message,
        fallbackInfo,
        metadata: {
          eventName: eventName || "Evento",
          requesterName,
          requesterCompany,
          requesterPosition: requester?.cargo || "",
          requesterEmail: requester?.correo || "",
          requesterPhone: requester?.telefono || "",
          acceptUrl: acceptPath,
          cancelUrl: rejectPath,
          contextNote: context?.contextNote,
        },
        tracking: { eventId, userId: advisorId, meetingId, type: "meeting_request" },
      });
    }

    if (policies.dashboardNotificationsEnabled !== false) {
      await addDoc(collection(db, "notifications"), {
        userId: advisorId,
        title: "Nueva solicitud de reunión",
        message: context?.contextNote
          ? `${requesterName || "Alguien"} te ha enviado una solicitud de reunión.\n\nMensaje: "${context.contextNote}"`
          : `${requesterName || "Alguien"} te ha enviado una solicitud de reunión.`,
        timestamp: new Date(),
        read: false,
        type: "meeting_request",
      });
    }

    // Fan-out al resto de asesores de su empresa: informativo, y con colleagueTakeoverEnabled
    // les indica que pueden tomarla si la persona solicitada no responde a tiempo
    if (effectiveCompanyNit) {
      const targetName = receiverData?.nombre?.trim() || "";
      const takeoverHours = Math.max(0, Number(policies.colleagueTakeoverAfterHours ?? 4) || 0);
      const takeoverLine = policies.colleagueTakeoverEnabled
        ? takeoverHours === 0
          ? ` Si ${targetName || "tu compañero"} no puede atenderla, puedes tomarla desde "Solicitudes" en la plataforma.`
          : ` Si ${targetName || "tu compañero"} no responde en ${takeoverHours} h, podrás tomarla desde "Solicitudes" en la plataforma.`
        : "";
      await notifyCompanyAdvisors({
        eventId,
        companyNit: effectiveCompanyNit,
        excludeUids: [requesterId, advisorId],
        policies,
        eventName,
        meetingId,
        whatsappBuilder: (advisor) => ({
          phone: advisor.telefono || "",
          message:
            `${requesterName || "Alguien"}${requesterCompany ? ` (${requesterCompany})` : ""} solicitó una reunión ` +
            (targetName ? `con tu compañero ${targetName}.` : "con tu compañero de empresa.") +
            takeoverLine,
          fallbackInfo: {
            enabled: fallbackEnabled,
            email: advisor.correo || "",
            subject: `Nueva solicitud de reunión - ${eventName || "Evento"}`,
            logoUrl: dashboardLogo || "",
          },
        }),
        dashboardNotif: {
          title: "Nueva solicitud de reunión",
          message:
            `${requesterName || "Alguien"} solicitó una reunión con ${targetName ? `tu compañero ${targetName}` : "tu compañero de empresa"}.` +
            takeoverLine,
          type: "meeting_request",
        },
      });
    }
  } else {
    // Solicitud compartida: mismo mensaje (con link de aceptar) para los asesores
    // con los que el solicitante puede reunirse según su rol
    await notifyCompanyAdvisors({
      eventId,
      companyNit: effectiveCompanyNit!,
      excludeUids: [requesterId],
      policies,
      meetingId,
      requesterTipo: requester?.tipoAsistente ?? "",
      whatsappBuilder: (advisor) => ({
        phone: advisor.telefono || "",
        message:
          whatsappApiVersion === "v2"
            ? context?.contextNote || "Sin mensaje adicional"
            : `📩 *Nueva solicitud de reunión para tu empresa*\n\n` +
              eventLine +
              `${requesterName || "Alguien"} quiere agendar una reunión con tu empresa:\n\n` +
              `👤 *Nombre:* ${requesterName}\n` +
              `🏢 *Empresa:* ${requesterCompany}\n` +
              contextLine +
              `\n*Cualquier asesor de tu empresa puede aceptarla (el primero se la queda):*\n` +
              `✅ *Aceptar:* \n${acceptUrl}/${advisor.id}\n\n` +
              `🔗 Ir al evento: \n${landingUrl}`,
        fallbackInfo: {
          enabled: fallbackEnabled,
          email: advisor.correo || "",
          subject: `Nueva solicitud de reunión - ${eventName || "Evento"}`,
          logoUrl: dashboardLogo || "",
        },
        metadata: {
          eventName: eventName || "Evento",
          requesterName,
          requesterCompany,
          requesterPosition: requester?.cargo || "",
          requesterEmail: requester?.correo || "",
          requesterPhone: requester?.telefono || "",
          // Enlaces propios de cada asesor (llevan su ID) para que, al abrirlos en un
          // navegador sin sesión, la página pueda iniciar su sesión sin pedirle ingresar.
          acceptUrl: `${acceptPath}/${advisor.id}`,
          cancelUrl: `${rejectPath}/${advisor.id}`,
          contextNote: context?.contextNote,
        },
      }),
      dashboardNotif: {
        title: "Nueva solicitud de reunión",
        message: `${requesterName || "Alguien"} solicitó una reunión con tu empresa.`,
        type: "meeting_request",
      },
    });
  }

  return { meetingId };
}

export interface PickAvailableCompanyAdvisorParams {
  eventId: string;
  eventConfig: any;
  policies: EventPolicies;
  requesterId: string;
  companyNit: string;
}

export interface PickAvailableCompanyAdvisorResult {
  receiverId: string;
  receiverPhone: string;
  slots: AgendaSlot[];
  eventDayISO: string;
}

/**
 * Modo "sin aceptación" (schedulingMode: requester_picks) para una solicitud de
 * empresa sin asesor específico: prueba los asesores en orden de menor carga
 * (menos reuniones activas) y devuelve el primero que tenga al menos un slot
 * libre, para que el caller abra su selector de horario con ese receptor. Si
 * ninguno tiene disponibilidad, devuelve `null`.
 */
export async function pickAvailableCompanyAdvisor(
  params: PickAvailableCompanyAdvisorParams,
): Promise<PickAvailableCompanyAdvisorResult | null> {
  const { eventId, eventConfig, policies, requesterId, companyNit } = params;

  const advisors = (
    await getCompanyAdvisors(eventId, companyNit, {
      tipo: await getUserTipo(requesterId),
      discoveryMode: policies.discoveryMode,
    })
  ).filter((a) => a.id !== requesterId);
  if (advisors.length === 0) return null;

  // Mesa fija de la empresa (fallback cuando el asesor no tiene una propia),
  // igual que en resolveFixedTableForReceiver / prepareSlotSelectionForRequest.
  const companySnap = await getDoc(doc(db, "events", eventId, "companies", companyNit));
  const companyData = companySnap.exists() ? companySnap.data() : null;
  const companyFixedTable = companyData?.fixedTable || null;
  // Agenda compartida: si la empresa la tiene activa, todos los asesores
  // VENDEDORES compiten por el mismo horario, sin necesidad de mesa fija
  // (se filtra por rol para no atar el calendario de un compañero comprador
  // registrado bajo el mismo NIT).
  const receiverGroupIds = companyData?.sharedAgenda
    ? advisors.filter((a) => isVendedor(a.tipoAsistente)).map((a) => a.id)
    : undefined;

  const counts = await Promise.all(
    advisors.map(async (advisor) => ({
      advisor,
      count: await countActiveMeetingsForAdvisor(eventId, advisor.id),
    })),
  );
  counts.sort((a, b) => a.count - b.count);

  for (const { advisor } of counts) {
    try {
      const { slots, eventDayISO } = await computeAvailableSlots({
        eventId,
        eventConfig,
        policies,
        requesterId,
        receiverId: advisor.id,
        receiverFixedTable: advisor.fixedTable || companyFixedTable || null,
        receiverGroupIds,
      });
      if (slots && slots.length > 0) {
        return { receiverId: advisor.id, receiverPhone: advisor.telefono || "", slots, eventDayISO };
      }
    } catch {
      continue;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// ¿Agenda llena? (aviso previo, p. ej. en el destacado en vivo)
// ---------------------------------------------------------------------------

export interface AgendaFullTarget {
  /** Uid de quien recibiría la reunión */
  uid: string;
  /** Mesa fija (de él o de su empresa), o null si va por pool */
  fixedTable?: string | null;
  /** Agenda compartida: uids cuyas reuniones también le ocupan el horario */
  groupIds?: string[];
}

const timeToMin = (t?: string) => {
  const [h, m] = String(t || "").split(":").map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};

/**
 * true si NINGUNO de los `targets` (asesores alternativos: basta uno libre) tiene un horario
 * futuro libre. Es un aviso previo y barato: no lee toda la agenda (pueden ser miles de slots
 * por día) sino la grilla de una sola mesa (la fija, o la 1 como molde de horarios en pool),
 * las reuniones aceptadas y los bloqueos de los targets. No considera que el pool de mesas se
 * agote ni la agenda de quien solicita: el flujo real (computeAvailableSlots) vuelve a validar.
 * Ante la duda (error, sin horarios futuros, sin duración) devuelve false para no bloquear.
 */
export async function isAgendaFull(params: {
  eventId: string;
  eventConfig: any;
  policies?: Partial<EventPolicies> | null;
  targets: AgendaFullTarget[];
}): Promise<boolean> {
  const { eventId, eventConfig, policies, targets } = params;
  const duration = Number(eventConfig?.meetingDuration) || 0;
  if (!eventId || !duration || !targets.length) return false;

  try {
    const allIds = Array.from(new Set(targets.flatMap((t) => [t.uid, ...(t.groupIds || [])])));
    const idSet = new Set(allIds);

    // Reuniones aceptadas de todos los involucrados (array-contains-any admite 30 valores)
    const chunks: string[][] = [];
    for (let i = 0; i < allIds.length; i += 30) chunks.push(allIds.slice(i, i + 30));
    const meetingSnaps = await Promise.all(
      chunks.map((ids) =>
        getDocs(
          query(
            collection(db, "events", eventId, "meetings"),
            where("status", "==", "accepted"),
            where("participants", "array-contains-any", ids),
          ),
        ),
      ),
    );
    // Con standby, los horarios en standby se ofrecen como respaldo: no cuentan como ocupados
    const ignoreStandby = !!(policies?.standbyCheckInRequired ?? eventConfig?.policies?.standbyCheckInRequired);
    const busy = new Map<string, { date: string | null; start: number; end: number }[]>();
    meetingSnaps.forEach((snap) =>
      snap.docs.forEach((d) => {
        const m = d.data();
        if (m.isExternal || (ignoreStandby && m.checkInStatus === "standby")) return;
        const [s, e] = String(m.timeSlot || "").split(" - ");
        const start = timeToMin(s);
        const end = timeToMin(e);
        if (start == null || end == null) return;
        (m.participants || []).forEach((p: string) => {
          if (!idSet.has(p)) return;
          if (!busy.has(p)) busy.set(p, []);
          busy.get(p)!.push({ date: m.meetingDate || null, start, end });
        });
      }),
    );

    // Horarios bloqueados por cada target
    const blocked = new Map<string, Set<string>>();
    await Promise.all(
      targets.map(async (t) => {
        const snap = await getDocs(
          query(collection(db, "users", t.uid, "blockedSlots"), where("eventId", "==", eventId)),
        );
        blocked.set(t.uid, new Set(snap.docs.map((d) => `${d.data().date}|${d.data().startTime}`)));
      }),
    );

    // Grilla de horarios por mesa (todas las fechas), cacheada por mesa
    const grids = new Map<string, Promise<AgendaSlot[]>>();
    const gridFor = (table: string | null) => {
      const key = table || "1";
      if (!grids.has(key)) {
        const n = Number(key);
        const values: (string | number)[] = Number.isFinite(n) ? [n, key] : [key];
        grids.set(
          key,
          getDocs(query(collection(db, "events", eventId, "agenda"), where("tableNumber", "in", values))).then(
            (snap) => snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as AgendaSlot),
          ),
        );
      }
      return grids.get(key)!;
    };

    const fallbackDate = eventConfig?.eventDates?.[0] || eventConfig?.eventDate || "";
    const nowMs = Date.now();

    const targetIsFull = async (t: AgendaFullTarget) => {
      const fixed = t.fixedTable ? String(t.fixedTable) : null;
      const grid = await gridFor(fixed);
      const occupied = [t.uid, ...(t.groupIds || [])].flatMap((id) => busy.get(id) || []);
      const blockedSet = blocked.get(t.uid) || new Set<string>();

      const future = grid.filter((slot) => {
        if (slot.isBreak) return false;
        const date = slot.date || fallbackDate;
        const start = timeToMin(slot.startTime);
        if (!date || start == null) return false;
        const at = parseISODate(date);
        at.setHours(Math.floor(start / 60), start % 60, 0, 0);
        if (at.getTime() <= nowMs) return false;
        const dayBreaks = eventConfig?.dailyConfig?.[date]?.breakBlocks ?? eventConfig?.breakBlocks ?? [];
        return !slotOverlapsBreakBlock(slot.startTime, duration, dayBreaks);
      });
      // Sin horarios futuros (evento terminado o agenda sin generar): no se avisa nada
      if (!future.length) return false;

      return !future.some((slot) => {
        const date = slot.date || fallbackDate;
        // Con mesa fija, la mesa también debe estar libre (la puede ocupar un compañero)
        if (fixed && !slot.available) return false;
        if (blockedSet.has(`${date}|${slot.startTime}`)) return false;
        const start = timeToMin(slot.startTime)!;
        const end = start + duration;
        return !occupied.some((r) => (r.date == null || r.date === date) && start < r.end && end > r.start);
      });
    };

    const results = await Promise.all(targets.map(targetIsFull));
    return results.every(Boolean);
  } catch (err) {
    console.warn("No se pudo verificar si la agenda está llena:", err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Tomar una solicitud dirigida a un compañero (policy colleagueTakeoverEnabled)
// ---------------------------------------------------------------------------

/** createdAt de una reunión (Timestamp de Firestore, Date o ISO) → ms; null si no hay */
export function meetingCreatedAtMs(createdAt: any): number | null {
  if (!createdAt) return null;
  if (typeof createdAt.toMillis === "function") return createdAt.toMillis();
  if (typeof createdAt.seconds === "number") return createdAt.seconds * 1000;
  const ms = new Date(createdAt).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Desde cuándo (ms) un compañero puede tomar una solicitud dirigida a otro representante.
 * null = nunca (policy apagada o la solicitud no está pendiente / no va a una persona).
 */
export function colleagueTakeoverAvailableAt(
  meeting: { status?: string; receiverId?: string | null; createdAt?: any },
  policies: Pick<EventPolicies, "colleagueTakeoverEnabled" | "colleagueTakeoverAfterHours">,
): number | null {
  if (!policies.colleagueTakeoverEnabled) return null;
  if (meeting.status !== "pending" || !meeting.receiverId) return null;
  const created = meetingCreatedAtMs(meeting.createdAt) ?? 0;
  const hours = Math.max(0, Number(policies.colleagueTakeoverAfterHours ?? 4) || 0);
  return created + hours * 3600 * 1000;
}

export class TakeoverNotAllowedError extends Error {
  handled = true;
  constructor(message: string) {
    super(message);
    this.name = "TakeoverNotAllowedError";
  }
}

/**
 * Transfiere a `newReceiverId` una solicitud pendiente dirigida a un compañero de su
 * misma empresa. Valida dentro de una transacción que siga pendiente, que siga dirigida
 * a la misma persona, que ambos sean de la misma empresa y que ya pasó el tiempo de
 * prioridad. Después de tomarla, el flujo normal de aceptación (prepareSlotSelection →
 * confirmAcceptWithSlot) la agenda con la agenda de quien la tomó.
 */
export async function takeOverMeetingRequest(params: {
  eventId: string;
  meetingId: string;
  newReceiverId: string;
  policies: EventPolicies;
}): Promise<{ previousReceiverId: string; requesterId: string }> {
  const { eventId, meetingId, newReceiverId, policies } = params;
  const mtgRef = doc(db, "events", eventId, "meetings", meetingId);
  const meRef = doc(db, "users", newReceiverId);

  const result = await runTransaction(db, async (tx) => {
    const [mtgSnap, meSnap] = await Promise.all([tx.get(mtgRef), tx.get(meRef)]);
    if (!mtgSnap.exists()) throw new TakeoverNotAllowedError("La solicitud ya no existe.");
    const mtg = mtgSnap.data() as any;
    if (mtg.status !== "pending") {
      throw new TakeoverNotAllowedError("Esta solicitud ya fue respondida o cancelada.");
    }
    const previousReceiverId: string | null = mtg.receiverId || null;
    if (!previousReceiverId) {
      throw new TakeoverNotAllowedError("Es una solicitud para toda la empresa: acéptala directamente.");
    }
    if (previousReceiverId === newReceiverId) {
      throw new TakeoverNotAllowedError("Esta solicitud ya está a tu nombre.");
    }
    const prevSnap = await tx.get(doc(db, "users", previousReceiverId));
    const myCompany = meSnap.exists() ? (meSnap.data() as any).companyId : null;
    const theirCompany = prevSnap.exists() ? (prevSnap.data() as any).companyId : null;
    if (!myCompany || myCompany !== theirCompany) {
      throw new TakeoverNotAllowedError("Solo un compañero de la misma empresa puede tomar esta solicitud.");
    }
    const availableAt = colleagueTakeoverAvailableAt(mtg, policies);
    if (availableAt == null) throw new TakeoverNotAllowedError("Este evento no permite tomar solicitudes de compañeros.");
    if (Date.now() < availableAt) {
      throw new TakeoverNotAllowedError("Todavía es el turno de la persona solicitada. Intenta más tarde.");
    }

    tx.update(mtgRef, {
      receiverId: newReceiverId,
      participants: [mtg.requesterId, newReceiverId],
      companyId: mtg.companyId || myCompany,
      takenFrom: previousReceiverId,
      takenAt: serverTimestamp(),
    });
    return {
      previousReceiverId,
      requesterId: mtg.requesterId as string,
      meName: String((meSnap.data() as any)?.nombre || "").trim(),
      prevName: String((prevSnap.data() as any)?.nombre || "").trim(),
    };
  });

  // Avisos in-app (la confirmación por WhatsApp llega al aceptar, con el nombre de quien la tomó)
  if (policies.dashboardNotificationsEnabled !== false) {
    const who = result.meName || "Un compañero de tu empresa";
    await Promise.all([
      addDoc(collection(db, "notifications"), {
        userId: result.previousReceiverId,
        title: "Un compañero tomó tu solicitud",
        message: `${who} tomó una solicitud de reunión que te habían enviado y la atenderá.`,
        timestamp: new Date(),
        read: false,
        type: "meeting_request",
      }),
      addDoc(collection(db, "notifications"), {
        userId: result.requesterId,
        title: "Tu solicitud será atendida por otra persona",
        message: `${who}, compañero de ${result.prevName || "la persona que solicitaste"}, atenderá tu solicitud de reunión.`,
        timestamp: new Date(),
        read: false,
        type: "meeting_request",
      }),
    ]).catch((e) => console.error("[takeOverMeetingRequest] Error creando notificaciones:", e));
  }

  return { previousReceiverId: result.previousReceiverId, requesterId: result.requesterId };
}
