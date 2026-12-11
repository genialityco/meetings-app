/**
 * Servicio para enviar mensajes de WhatsApp usando la API configurada
 *
 * Los envíos por la API oficial (v2) que reciben `tracking` (con eventId) quedan
 * registrados en events/{eventId}/waMessages — ver src/utils/waTracking.ts.
 */
import { logWaMessage, readWaSendResult, type WaTrackingContext } from "./waTracking";
import { buildAccessLink } from "./accessLink";
import { AGENDA_DATE_PARAM, AGENDA_MEETING_PARAM } from "./agendaLink";

/**
 * Link de acceso directo (/acceso/:eventId/:userId) de quien recibe el mensaje,
 * tomado del tracking. Con meetingId abre su Agenda en esa reunión (AutoLoginPage
 * reenvía los query params al dashboard). null si falta el destinatario.
 */
function recipientAccessLink(tracking?: WaTrackingContext, meetingDate?: string): string | null {
  if (!tracking?.eventId || !tracking?.userId) return null;
  const params = new URLSearchParams();
  if (tracking.meetingId) params.set(AGENDA_MEETING_PARAM, tracking.meetingId);
  if (tracking.meetingId && meetingDate) params.set(AGENDA_DATE_PARAM, meetingDate);
  const qs = params.toString();
  return `${buildAccessLink(tracking.eventId, tracking.userId)}${qs ? `?${qs}` : ""}`;
}

/** Sufijo de un link para un botón URL dinámico de Meta (https://<app>/{{1}}) */
const urlSuffix = (link: string) => link.replace(/^https?:\/\/[^/]+\/?/, "");

interface WhatsAppV1Payload {
  clientId: string;
  phone: string;
  message: string;
}

interface WhatsAppV2Payload {
  accountId: string;
  to: string;
  eventName: string;
  requesterName: string;
  requesterCompany: string;
  requesterPosition?: string;
  requesterEmail?: string;
  requesterPhone?: string;
  message: string;
  acceptUrl?: string;
  cancelUrl?: string;
  /** solicitud_reunion_v2: link de acceso a la plataforma de quien recibe la solicitud */
  platformUrl?: string;
  fallbackEmail?: string;
  fallbackSubject?: string;
  fallbackHtml?: string;
}

interface WhatsAppV2ConfirmationPayload {
  accountId: string;
  to: string;
  eventName: string;
  acceptedBy: string;
  meetingWith: string;
  company: string;
  schedule: string;
  table: string;
  /** confirmacion_reunion_v2: datos de contacto de la contraparte */
  counterpartPhone?: string;
  counterpartEmail?: string;
  /** confirmacion_reunion_v2: sufijo del botón "Ver mi agenda" (acceso/<eventId>/<uid>?...) */
  agendaUrl?: string;
  fallbackEmail?: string;
  fallbackSubject?: string;
  fallbackHtml?: string;
}

interface WhatsAppV2CancellationPayload {
  accountId: string;
  to: string;
  eventName: string;
  meetingWith: string;
  company: string;
  day: string;
  schedule: string;
  table: string;
  fallbackEmail?: string;
  fallbackSubject?: string;
  fallbackHtml?: string;
}

interface WhatsAppV2RejectionPayload {
  accountId: string;
  to: string;
  eventName: string;
  rejectedByName: string;
  rejectedByCompany: string;
  fallbackEmail?: string;
  fallbackSubject?: string;
  fallbackHtml?: string;
}

interface WhatsAppV2NotificationPayload {
  accountId: string;
  userId: string;
  message: string;
}

interface WhatsAppV2TemplatePayload {
  accountId: string;
  to: string;
  templateName: string;
  language: string;
  parameters: string[];
}

interface SendWhatsAppOptions {
  apiVersion: "v1" | "v2";
  phone: string;
  message: string;
  fallbackInfo?: {
    enabled: boolean;
    email: string;
    subject: string;
  };
  metadata?: {
    eventName?: string;
    requesterName?: string;
    requesterCompany?: string;
    requesterPosition?: string;
    requesterEmail?: string;
    requesterPhone?: string;
    acceptUrl?: string;
    cancelUrl?: string;
    contextNote?: string;
  };
  /** Solo aplica a v2 (se registra como "meeting_request" salvo que tracking.type indique otro) */
  tracking?: WaTrackingContext;
}

const API_V1_URL = import.meta.env.VITE_WHATSAPP_API_V1 as string || "https://apiwhatsapp.geniality.com.co/api/send";
const API_V2_URL = import.meta.env.VITE_WHATSAPP_API_V2 as string || "https://apiwhatsapp.geniality.com.co";
const ACCOUNT_ID = import.meta.env.VITE_WHATSAPP_ACCOUNT_ID as string || "geniality";
const CLIENT_ID = "genialitybussinesstest1";


/**
 * Envía un mensaje de WhatsApp usando la API configurada
 */
export async function sendWhatsAppMessage(options: SendWhatsAppOptions): Promise<boolean> {
  const { apiVersion, phone, message, metadata = {} } = options;

  // Limpiar número de teléfono (ya viene con prefijo)
  const fullPhone = phone.replace(/[^\d]/g, "");

  // Variables for fallback content
  const cleanAcceptUrl = metadata.acceptUrl 
    ? metadata.acceptUrl.replace(/^\//, '') 
    : "dashboard";
  const cleanCancelUrl = metadata.cancelUrl 
    ? metadata.cancelUrl.replace(/^\//, '') 
    : "dashboard";
  const requesterName = metadata.requesterName?.trim() || "Asistente";
  const requesterCompany = metadata.requesterCompany?.trim() || "Compañia";

  try {
    let isSuccess = false;

    if (apiVersion === "v2") {
      // Limpiar el mensaje para evitar errores con newlines/tabs en la plantilla V2
      const cleanMessage = (message || "Sin mensaje adicional")
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\s{2,}/g, " ")
        .trim();

      const payload: WhatsAppV2Payload = {
        accountId: ACCOUNT_ID,
        to: fullPhone,
        eventName: metadata.eventName || "Evento",
        requesterName,
        requesterCompany,
        requesterPosition: metadata.requesterPosition || "Cargo",
        requesterEmail: metadata.requesterEmail || "Email",
        requesterPhone: metadata.requesterPhone || "Telefono",
        message: cleanMessage || " ", // Mensaje limpio sin saltos de línea ni excesos de espacios
        acceptUrl: cleanAcceptUrl,
        cancelUrl: cleanCancelUrl,
        platformUrl: recipientAccessLink(options.tracking && { ...options.tracking, meetingId: undefined }) || undefined,
      };

      console.log(
        "[whatsappService] sendWhatsAppMessage v2 - fallbackInfo recibido:",
        options.fallbackInfo,
      );

      if (options.fallbackInfo?.enabled && options.fallbackInfo.email) {
        console.log("[whatsappService] Fallback de email ACTIVADO para:", options.fallbackInfo.email);
        const baseUrl = typeof window !== "undefined" ? window.location.origin : "";
        const emailAcceptUrl = `${baseUrl}/${cleanAcceptUrl}`;
        const emailCancelUrl = `${baseUrl}/${cleanCancelUrl}`;
        const btnStyle = "display: inline-block; padding: 12px 24px; margin: 10px; color: white; text-decoration: none; border-radius: 6px; font-weight: bold; text-align: center; font-size: 14px;";

        const contentHtml = `
          <p>Hola,</p>
          <p>Te informamos que recibiste una solicitud de reunión por WhatsApp, pero no pudimos entregarla a tu número registrado.</p>
          
          <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; margin: 20px 0;">
            <h3 style="margin-top: 0; color: #111827; font-size: 16px;">Detalles de la solicitud:</h3>
            <ul style="margin-bottom: 15px; padding-left: 20px;">
              <li style="margin-bottom: 8px;"><strong>Evento:</strong> ${metadata.eventName || "Evento"}</li>
              <li style="margin-bottom: 8px;"><strong>De:</strong> ${requesterName}</li>
              <li style="margin-bottom: 8px;"><strong>Empresa:</strong> ${requesterCompany}</li>
              <li style="margin-bottom: 8px;"><strong>Cargo:</strong> ${metadata.requesterPosition || "Cargo"}</li>
              <li style="margin-bottom: 8px;"><strong>Email:</strong> ${metadata.requesterEmail || "Email"}</li>
              <li style="margin-bottom: 8px;"><strong>Teléfono:</strong> ${metadata.requesterPhone || "Telefono"}</li>
            </ul>
            <p style="margin: 0; font-style: italic; background-color: #e5e7eb; padding: 10px; border-radius: 4px;">"${message.replace(/\n/g, '<br>')}"</p>
          </div>
          
          <p style="text-align: center; margin-top: 25px;"><strong>¿Qué deseas hacer con esta solicitud?</strong></p>
          <div style="text-align: center; margin-bottom: 20px;">
            <a href="${emailAcceptUrl}" style="${btnStyle} background-color: #10b981;">Aceptar reunión</a>
            <a href="${emailCancelUrl}" style="${btnStyle} background-color: #ef4444;">Rechazar reunión</a>
          </div>
        `;

        payload.fallbackEmail = options.fallbackInfo.email;
        payload.fallbackSubject = options.fallbackInfo.subject;
        payload.fallbackHtml = buildEmailHtml(options.fallbackInfo.subject, contentHtml, options.fallbackInfo.logoUrl);
      } else {
        console.log(
          "[whatsappService] Fallback de email NO activado (fallbackInfo ausente, enabled=false, o sin email). No se enviará correo de respaldo si el WhatsApp falla.",
        );
      }

      console.log("[whatsappService] send-meeting-request payload:", {
        ...payload,
        fallbackHtml: payload.fallbackHtml ? `[${payload.fallbackHtml.length} chars]` : undefined,
      });

      const response = await fetch(`${API_V2_URL}/api/send-meeting-request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const result = await readWaSendResult(response, "send-meeting-request");
      isSuccess = result.ok;
      await logWaMessage({
        tracking: options.tracking,
        type: "meeting_request",
        to: fullPhone,
        result,
        fallbackEmail: !!payload.fallbackEmail,
      });
    } else {
      // API V1: Simple (default)
      const payload: WhatsAppV1Payload = {
        clientId: CLIENT_ID,
        phone: fullPhone,
        message: message,
      };

      console.log("[whatsappService] v1 no soporta email de respaldo. payload:", payload);

      const response = await fetch(API_V1_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      isSuccess = response.ok;
      try {
        const responseData = await response.clone().json();
        console.log("[whatsappService] v1 send response:", response.status, responseData);
        if (responseData && (responseData.success === false || responseData.error)) {
          isSuccess = false;
        }
      } catch (e) {
        console.log("[whatsappService] v1 send response (no-JSON):", response.status, await response.clone().text());
      }
    }

    if (!isSuccess) {
      console.error("[whatsappService] Error sending WhatsApp message, fallback handled by backend if V2");
    }

    return isSuccess;
  } catch (error) {
    console.error("[whatsappService] Error sending WhatsApp message:", error);
    if (apiVersion === "v2") {
      await logWaMessage({ tracking: options.tracking, type: "meeting_request", to: fullPhone, result: networkError(error) });
    }
    return false;
  }
}

/**
 * Formatea un número de teléfono para WhatsApp
 */
export function formatPhoneForWhatsApp(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  
  if (digits.length === 10 && digits.startsWith("3")) {
    return "57" + digits;
  }
  if (digits.length === 12 && digits.startsWith("57")) {
    return digits;
  }
  if (digits.length === 11 && digits.startsWith("03")) {
    return "57" + digits.slice(1);
  }
  
  return digits;
}

/**
 * Envía un mensaje de confirmación de reunión usando WhatsApp API V2
 */
export async function sendMeetingConfirmation(options: {
  phone: string;
  eventName: string;
  acceptedBy: string;
  meetingWith: string;
  company: string;
  schedule: string;
  table: string;
  /** Teléfono y correo de la contraparte (confirmacion_reunion_v2) */
  counterpartPhone?: string;
  counterpartEmail?: string;
  /** Fecha de la reunión (YYYY-MM-DD) para abrir la Agenda en ese día desde el botón */
  meetingDate?: string;
  fallbackInfo?: {
    enabled: boolean;
    email: string;
    subject: string;
    logoUrl?: string;
  };
  /** Con eventId + userId (destinatario) se arma el botón "Ver mi agenda" */
  tracking?: WaTrackingContext;
}): Promise<boolean> {
  const { phone, eventName, acceptedBy, meetingWith, company, schedule, table, fallbackInfo, tracking } = options;
  const counterpartPhone = (options.counterpartPhone || "").trim();
  const counterpartEmail = (options.counterpartEmail || "").trim();
  const agendaLink = recipientAccessLink(tracking, options.meetingDate);

  // Limpiar número de teléfono (ya viene con prefijo)
  const fullPhone = phone.replace(/[^\d]/g, "");

  try {
    const payload: WhatsAppV2ConfirmationPayload = {
      accountId: ACCOUNT_ID,
      to: fullPhone,
      eventName,
      acceptedBy,
      meetingWith,
      company,
      schedule,
      table,
      counterpartPhone,
      counterpartEmail,
      // Sin destinatario no hay botón: el backend envía la plantilla anterior
      agendaUrl: agendaLink ? urlSuffix(agendaLink) : undefined,
    };

    if (fallbackInfo?.enabled && fallbackInfo.email) {
      const contentHtml = `
        <p>Hola,</p>
        <p>Se intentó enviar una confirmación de reunión por WhatsApp pero el número no existe o no está registrado.</p>
        
        <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; margin: 20px 0;">
          <h3 style="margin-top: 0; color: #111827; font-size: 16px;">Detalles de tu reunión:</h3>
          <ul style="margin-bottom: 0; padding-left: 20px;">
            <li style="margin-bottom: 8px;"><strong>Evento:</strong> ${eventName}</li>
            <li style="margin-bottom: 8px;"><strong>Con:</strong> ${meetingWith}</li>
            <li style="margin-bottom: 8px;"><strong>Reunión aceptada por:</strong> ${acceptedBy}</li>
            <li style="margin-bottom: 8px;"><strong>Empresa:</strong> ${company}</li>
            ${counterpartPhone ? `<li style="margin-bottom: 8px;"><strong>Teléfono:</strong> ${counterpartPhone}</li>` : ""}
            ${counterpartEmail ? `<li style="margin-bottom: 8px;"><strong>Correo:</strong> ${counterpartEmail}</li>` : ""}
            <li style="margin-bottom: 8px;"><strong>Horario:</strong> ${schedule}</li>
            <li><strong>Mesa:</strong> ${table}</li>
          </ul>
        </div>
        ${
          agendaLink
            ? `<div style="text-align: center; margin: 20px 0;"><a href="${agendaLink}" style="display: inline-block; padding: 12px 24px; color: white; background-color: #3b82f6; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 14px;">Ver mi agenda</a></div>`
            : ""
        }
      `;

      payload.fallbackEmail = fallbackInfo.email;
      payload.fallbackSubject = fallbackInfo.subject;
      payload.fallbackHtml = buildEmailHtml(fallbackInfo.subject, contentHtml, fallbackInfo.logoUrl);
    } else {
      console.log("[whatsappService] send-meeting-confirmation: fallback de email NO activado. fallbackInfo:", fallbackInfo);
    }

    console.log("[whatsappService] send-meeting-confirmation payload (email:", payload.fallbackEmail, "):", payload);

    const response = await fetch(`${API_V2_URL}/api/send-meeting-confirmation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const result = await readWaSendResult(response, "send-meeting-confirmation");
    await logWaMessage({ tracking, type: "meeting_confirmation", to: fullPhone, result, fallbackEmail: !!payload.fallbackEmail });

    if (!result.ok) {
      console.error("[whatsappService] Error sending meeting confirmation");
      return false;
    }

    return true;
  } catch (error) {
    console.error("Error sending meeting confirmation:", error);
    await logWaMessage({ tracking, type: "meeting_confirmation", to: fullPhone, result: networkError(error) });
    return false;
  }
}

/**
 * Envía un mensaje de cancelación de reunión usando WhatsApp API V2
 */
export async function sendMeetingCancellation(options: {
  phone: string;
  eventName: string;
  meetingWith: string;
  company: string;
  day: string;
  schedule: string;
  table: string;
  fallbackInfo?: {
    enabled: boolean;
    email: string;
    subject: string;
    logoUrl?: string;
  };
  tracking?: WaTrackingContext;
}): Promise<boolean> {
  const { phone, eventName, meetingWith, company, day, schedule, table, fallbackInfo, tracking } = options;

  // Limpiar número de teléfono (ya viene con prefijo)
  const fullPhone = phone.replace(/[^\d]/g, "");

  try {
    const payload: WhatsAppV2CancellationPayload = {
      accountId: ACCOUNT_ID,
      to: fullPhone,
      eventName,
      meetingWith,
      company,
      day,
      schedule,
      table,
    };

    if (fallbackInfo?.enabled && fallbackInfo.email) {
      const contentHtml = `
        <p>Hola,</p>
        <p>Se intentó enviar una cancelación de reunión por WhatsApp pero el número no existe o no está registrado.</p>
        
        <div style="background-color: #fef2f2; padding: 20px; border-radius: 8px; margin: 20px 0; border: 1px solid #fee2e2;">
          <h3 style="margin-top: 0; color: #b91c1c; font-size: 16px;">Detalles de la reunión cancelada:</h3>
          <ul style="margin-bottom: 0; padding-left: 20px; color: #991b1b;">
            <li style="margin-bottom: 8px;"><strong>Evento:</strong> ${eventName}</li>
            <li style="margin-bottom: 8px;"><strong>Reunión cancelada con:</strong> ${meetingWith}</li>
            <li style="margin-bottom: 8px;"><strong>Empresa:</strong> ${company}</li>
            <li style="margin-bottom: 8px;"><strong>Día:</strong> ${day}</li>
            <li style="margin-bottom: 8px;"><strong>Horario:</strong> ${schedule}</li>
            <li><strong>Mesa:</strong> ${table}</li>
          </ul>
        </div>
      `;

      payload.fallbackEmail = fallbackInfo.email;
      payload.fallbackSubject = fallbackInfo.subject;
      payload.fallbackHtml = buildEmailHtml(fallbackInfo.subject, contentHtml, fallbackInfo.logoUrl);
    } else {
      console.log("[whatsappService] send-meeting-cancelled: fallback de email NO activado. fallbackInfo:", fallbackInfo);
    }

    console.log("[whatsappService] send-meeting-cancelled payload (email:", payload.fallbackEmail, "):", payload);

    const response = await fetch(`${API_V2_URL}/api/send-meeting-cancelled`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const result = await readWaSendResult(response, "send-meeting-cancelled");
    await logWaMessage({ tracking, type: "meeting_cancelled", to: fullPhone, result, fallbackEmail: !!payload.fallbackEmail });

    if (!result.ok) {
      console.error("[whatsappService] Error sending meeting cancellation");
      return false;
    }

    return true;
  } catch (error) {
    console.error("Error sending meeting cancellation:", error);
    await logWaMessage({ tracking, type: "meeting_cancelled", to: fullPhone, result: networkError(error) });
    return false;
  }
}

/**
 * Envía un mensaje de rechazo de reunión usando WhatsApp API V2
 */
export async function sendMeetingRejection(options: {
  phone: string;
  eventName: string;
  rejectedByName: string;
  rejectedByCompany: string;
  fallbackInfo?: {
    enabled: boolean;
    email: string;
    subject: string;
    logoUrl?: string;
  };
  tracking?: WaTrackingContext;
}): Promise<boolean> {
  const { phone, eventName, rejectedByName, rejectedByCompany, fallbackInfo, tracking } = options;

  // Limpiar número de teléfono (ya viene con prefijo)
  const fullPhone = phone.replace(/[^\d]/g, "");

  try {
    const payload: WhatsAppV2RejectionPayload = {
      accountId: ACCOUNT_ID,
      to: fullPhone,
      eventName,
      rejectedByName,
      rejectedByCompany,
    };

    if (fallbackInfo?.enabled && fallbackInfo.email) {
      const contentHtml = `
        <p>Hola,</p>
        <p>Se intentó enviar un rechazo de reunión por WhatsApp pero el número no existe o no está registrado.</p>
        
        <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; margin: 20px 0;">
          <h3 style="margin-top: 0; color: #111827; font-size: 16px;">Detalles:</h3>
          <ul style="margin-bottom: 0; padding-left: 20px;">
            <li style="margin-bottom: 8px;"><strong>Evento:</strong> ${eventName}</li>
            <li style="margin-bottom: 8px;"><strong>Rechazada por:</strong> ${rejectedByName}</li>
            <li><strong>Empresa:</strong> ${rejectedByCompany}</li>
          </ul>
        </div>
      `;

      payload.fallbackEmail = fallbackInfo.email;
      payload.fallbackSubject = fallbackInfo.subject;
      payload.fallbackHtml = buildEmailHtml(fallbackInfo.subject, contentHtml, fallbackInfo.logoUrl);
    } else {
      console.log("[whatsappService] send-meeting-rejection: fallback de email NO activado. fallbackInfo:", fallbackInfo);
    }

    console.log("[whatsappService] send-meeting-rejection payload (email:", payload.fallbackEmail, "):", payload);

    const response = await fetch(`${API_V2_URL}/api/send-meeting-rejection`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const result = await readWaSendResult(response, "send-meeting-rejection");
    await logWaMessage({ tracking, type: "meeting_rejected", to: fullPhone, result, fallbackEmail: !!payload.fallbackEmail });

    if (!result.ok) {
      console.error("[whatsappService] Error sending meeting rejection");
      return false;
    }

    return true;
  } catch (error) {
    console.error("Error sending meeting rejection:", error);
    await logWaMessage({ tracking, type: "meeting_rejected", to: fullPhone, result: networkError(error) });
    return false;
  }
}

/**
 * Envía una notificación genérica de bienvenida o información usando WhatsApp API V2
 */
export async function sendWelcomeNotification(options: {
  phone: string;
  name: string;
  eventName: string;
  eventId?: string;
  badgeUrl?: string;
  headerImageUrl?: string;
  date?: string;
  time?: string;
  sendEmail?: boolean;
  fallbackInfo?: {
    enabled: boolean;
    email: string;
    subject: string;
    logoUrl?: string;
  };
  tracking?: WaTrackingContext;
}): Promise<boolean> {
  const { phone, name, eventName, eventId, badgeUrl, headerImageUrl, date, time, fallbackInfo, tracking } = options;

  // Limpiar número de teléfono (ya viene con prefijo)
  const fullPhone = phone.replace(/[^\d]/g, "");

  try {
    const payload: any = {
      accountId: ACCOUNT_ID,
      to: fullPhone,
      userName: name,
      eventName: eventName,
      badgeUrl: badgeUrl,
      sendEmail: true,
      headerImageUrl: headerImageUrl,
      date: date || "Por definir",
      time: time || "Por definir",
    };

    if (fallbackInfo?.enabled && fallbackInfo.email) {
      const baseUrl = typeof window !== "undefined" ? window.location.origin : "";
      const landingUrl = eventId ? `${baseUrl}/event/${eventId}` : `${baseUrl}`;
      const btnStyle = "display: inline-block; padding: 12px 24px; margin: 15px 0; color: white; background-color: #3b82f6; text-decoration: none; border-radius: 6px; font-weight: bold; text-align: center; font-size: 14px;";

      const contentHtml = `
        <p>Hola <strong>${name}</strong>,</p>
        <p>¡Bienvenido/a al evento <strong>${eventName}</strong>!</p>
        <p>Te dejamos también por aquí la confirmación de tu registro.</p>
        
        <div style="background-color: #eff6ff; padding: 20px; border-radius: 8px; margin: 20px 0; border: 1px solid #bfdbfe;">
          <h3 style="margin-top: 0; color: #1e3a8a; font-size: 16px;">Detalles del evento:</h3>
          <ul style="margin-bottom: 0; padding-left: 20px; color: #1e40af;">
            <li style="margin-bottom: 8px;"><strong>Fecha:</strong> ${date || "Por definir"}</li>
            <li><strong>Hora:</strong> ${time || "Por definir"}</li>
          </ul>
        </div>

        <p>Puedes acceder al evento para ver tu acreditación y más detalles.</p>

        <div style="text-align: center; margin-top: 25px;">
          <a href="${landingUrl}" style="${btnStyle}">Ir al Evento</a>
        </div>
      `;

      payload.fallbackEmail = fallbackInfo.email;
      payload.fallbackSubject = fallbackInfo.subject;
      payload.fallbackHtml = buildEmailHtml(fallbackInfo.subject, contentHtml, fallbackInfo.logoUrl);
    } else {
      console.log("[whatsappService] send-welcome: fallback de email NO activado. fallbackInfo:", fallbackInfo);
    }

    console.log("[whatsappService] send-welcome payload (sendEmail:", payload.sendEmail, "fallbackEmail:", payload.fallbackEmail, "):", payload);

    const response = await fetch(`${API_V2_URL}/api/send-welcome`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const result = await readWaSendResult(response, "send-welcome");
    await logWaMessage({ tracking, type: "welcome", to: fullPhone, result, fallbackEmail: !!payload.fallbackEmail });

    if (!result.ok) {
      console.error("[whatsappService] Error sending welcome notification");
      return false;
    }

    return true;
  } catch (error) {
    console.error("Error sending welcome notification:", error);
    await logWaMessage({ tracking, type: "welcome", to: fullPhone, result: networkError(error) });
    return false;
  }
}

/**
 * Aviso informativo a un compañero de empresa con una plantilla aprobada en Meta
 * (policy advisorNoticeTemplate). Cuerpo: {{1}} nombre, {{2}} evento, {{3}} aviso;
 * el botón URL dinámico (índice 0) recibe `buttonSuffix`.
 */
export async function sendAdvisorNoticeTemplate(options: {
  phone: string;
  templateName: string;
  language?: string;
  name: string;
  eventName: string;
  notice: string;
  buttonSuffix?: string;
  fallbackInfo?: {
    enabled: boolean;
    email: string;
    subject: string;
    logoUrl?: string;
  };
  tracking?: WaTrackingContext;
}): Promise<boolean> {
  const { phone, templateName, language, name, eventName, notice, buttonSuffix, fallbackInfo, tracking } = options;
  // Meta rechaza parámetros con saltos de línea, tabs o más de 4 espacios seguidos
  const clean = (v: string, def: string) =>
    String(v || "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim() || def;
  const fullPhone = phone.replace(/[^\d]/g, "");

  try {
    const payload: any = {
      accountId: ACCOUNT_ID,
      to: fullPhone,
      templateName,
      languageCode: language || "es",
      parameters: [clean(name, "asesor"), clean(eventName, "el evento"), clean(notice, "Hay novedades en las reuniones de tu empresa.")],
    };
    if (buttonSuffix) {
      payload.buttonUrl = buttonSuffix;
      payload.buttonIndex = "0";
    }

    if (fallbackInfo?.enabled && fallbackInfo.email) {
      const contentHtml = `
        <p>Hola <strong>${clean(name, "")}</strong>,</p>
        <p>Te informamos sobre la actividad de tu empresa en <strong>${clean(eventName, "el evento")}</strong>:</p>
        <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; margin: 20px 0;">
          <p style="margin: 0;">${clean(notice, "")}</p>
        </div>
      `;
      payload.fallbackEmail = fallbackInfo.email;
      payload.fallbackSubject = fallbackInfo.subject;
      payload.fallbackHtml = buildEmailHtml(fallbackInfo.subject, contentHtml, fallbackInfo.logoUrl);
    }

    const response = await fetch(`${API_V2_URL}/api/send-template`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const result = await readWaSendResult(response, "send-template (aviso empresa)");
    await logWaMessage({ tracking, type: "advisor_notice", to: fullPhone, result, fallbackEmail: !!payload.fallbackEmail });
    return result.ok;
  } catch (error) {
    console.error("Error sending advisor notice:", error);
    await logWaMessage({ tracking, type: "advisor_notice", to: fullPhone, result: networkError(error) });
    return false;
  }
}

/** Resultado de un envío que no obtuvo respuesta del backend (red, CORS, etc.) */
function networkError(error: unknown) {
  return { ok: false, messageId: null, error: String((error as any)?.message || error).slice(0, 300), errorCode: "network" };
}

/**
 * Construye el HTML base para los correos de fallback
 */
function buildEmailHtml(subject: string, contentHtml: string, logoUrl?: string): string {
  const logoHtml = logoUrl 
    ? `<div style="text-align: center; margin-bottom: 20px;"><img src="${logoUrl}" alt="Logo" style="max-width: 200px; max-height: 80px;" /></div>` 
    : '';

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>${subject}</title>
    </head>
    <body style="font-family: Arial, sans-serif; background-color: #f9fafb; color: #374151; margin: 0; padding: 20px;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
        <div style="padding: 30px;">
          ${logoHtml}
          ${contentHtml}
        </div>
        <div style="background-color: #f3f4f6; padding: 15px; text-align: center; font-size: 12px; color: #6b7280; border-top: 1px solid #e5e7eb;">
          <p style="margin: 0;">Este es un mensaje automático de la plataforma de agendamiento.</p>
        </div>
      </div>
    </body>
    </html>
  `;
}
