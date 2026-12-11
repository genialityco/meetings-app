import type { CompanySurveyConfig } from "../../utils/companySurvey";
// Dashboard/types.ts

export interface Contacto {
  correo?: string;
  telefono?: string;
}

export interface Assistant {
  id: string;
  nombre: string;
  empresa?: string;
  cargo?: string;
  photoURL?: string;
  contacto?: {
    correo?: string;
    telefono?: string;
  };
  correo?: string;
  telefono?: string;
  descripcion?: string;
  interesPrincipal?: string;
  necesidad?: string;
  lastConnectionDateTime?: string;
  connectedToday?: boolean;
  /** NIT normalizado de la empresa (mismo id que el doc events/{eventId}/companies/{companyId}) */
  companyId?: string | null;
  company_razonSocial?: string;
  tipoAsistente?: string;
  /** Mesa fija asignada directamente al asistente (o heredada de su empresa) */
  fixedTable?: string | null;
  /** Puntos/tickets acumulados para el sorteo del evento (política raffleEnabled) */
  raffleTickets?: number;
  [key: string]: any;
}

export interface Meeting {
  id: string;
  requesterId: string;
  /** null = solicitud dirigida a empresa (companyId), aún no reclamada por un asesor específico */
  receiverId: string | null;
  timeSlot?: string;
  tableAssigned?: string;
  meetingDate?: string; // Fecha específica de la reunión "YYYY-MM-DD"
  status?: string;
  productId?: string | null;
  companyId?: string | null;
  contextNote?: string;
  [key: string]: any; // Permite campos adicionales de Firestore
}

export interface MeetingContext {
  productId?: string | null;
  companyId?: string | null;
  contextNote?: string;
  /** Solicitud nacida del destacado en vivo (events/{eventId}/spotlights/{id}): métricas */
  spotlightId?: string;
}

export interface ParticipantInfo extends Assistant {}

export type NotificationType =
  | "meeting_request"
  | "meeting_accepted"
  | "meeting_rejected"
  | "meeting_cancelled"
  | "meeting_modified"
  | "high_affinity";

export interface Notification {
  id: string;
  title: string;
  message: string;
  read: boolean;
  timestamp: any;
  type?: NotificationType;
  entityType?: "assistant" | "product" | "company"; // Tipo de entidad relacionada
  entityId?: string; // ID de la entidad relacionada
  affinityScore?: number; // Score de afinidad (para notificaciones de alta afinidad)
  eventId?: string;
}

export interface AgendaSlot {
  id: string;
  date: string; // NUEVO: fecha del slot en formato "YYYY-MM-DD"
  startTime: string;
  endTime: string;
  tableNumber: number | string;
  available?: boolean;
  eventId?: string;
  meetingId?: string;
  isBreak?: boolean;
  blockedBy?: string; // UID del usuario que bloqueó el slot
}

/** Políticas de evento configurables por admin */
export interface EventPolicies {
  roleMode: "buyer_seller" | "open";
  tableMode: "pool" | "fixed";
  /** "all" = todos ven a todos; "by_role" = solo roles opuestos; "sellers_see_all" = vendedores ven a todos, compradores solo a vendedores (ver canDiscoverAttendee) */
  discoveryMode: "all" | "by_role" | "sellers_see_all";
  schedulingMode: "manual" | "requester_picks";
  /** Redirige vendedores a "Mis productos" en su primer ingreso y oculta ese tab a compradores */
  sellerRedirectToProducts?: boolean;
  /** Oculta el selector "Tipo de asistente" en el formulario público y fuerza todo registro como "Comprador" (los vendedores se asignan manualmente desde el panel admin) */
  forceBuyerRoleOnRegistration?: boolean;
  /** Análoga a forceBuyerRoleOnRegistration pero fuerza "Vendedor". Mutuamente excluyente con la de comprador (el modal admin impide activar ambas; si llegaran ambas, prevalece comprador) */
  forceSellerRoleOnRegistration?: boolean;
  /** Permite forzar el rol del registro con un parámetro de URL (p. ej. /event/:id?rol=vendedor). Prevalece sobre los forzados globales (ver getForcedRegistrationRole) */
  roleUrlParamEnabled?: boolean;
  /** Nombre del parámetro de URL (por defecto "rol") */
  roleUrlParamName?: string;
  /** Valor del parámetro que representa cada rol (por defecto "comprador"/"vendedor") */
  roleUrlParamValues?: { comprador?: string; vendedor?: string } | null;
  /** Campos visibles en las tarjetas del dashboard (configuración independiente por vista) */
  cardFieldsConfig?: {
    attendeeCard: string[];
    companyCard: string[];
  };
  uiViewsEnabled: {
    chatbot: boolean;
    matches: boolean;
    attendees: boolean;
    companies: boolean;
    products: boolean;
  };
  /**
   * Orden de las pestañas principales del dashboard del asistente.
   * Claves válidas: "chatbot" | "matches" | "attendees" | "companies" | "products" | "activity" | "survey".
   * Las vistas habilitadas que no aparezcan aquí se muestran al final.
   */
  viewsOrder?: string[];
  /** Versión de la API de WhatsApp a usar */
  whatsappApiVersion?: "v1" | "v2";
  /** Reasignar automáticamente el slot cuando se cancela una reunión */
  autoReassignOnCancel?: boolean;
  /** Bloquear encuesta para ciertos roles: "none" | "compradores" | "vendedores" | "ambos" */
  surveyBlockedFor?: "none" | "compradores" | "vendedores" | "ambos";
  /** Modo de encuesta: "default" usa los campos originales, "custom" usa surveyConfig por rol */
  surveyMode?: "default" | "custom";
  /** Forzar confirmación de reuniones pasadas antes de continuar */
  meetingConfirmationEnabled?: boolean;
  /** Reuniones pasan a standby hasta que ambos participantes hagan check-in */
  standbyCheckInRequired?: boolean;
  /** Asignar número de identificación al registrarse (ej: 1C, 2V) */
  attendeeIdEnabled?: boolean;
  /** Habilitar envío de notificaciones por WhatsApp */
  whatsappNotificationsEnabled?: boolean;
  /** Enviar correo si falla el envío de la notificación de WhatsApp */
  fallbackEmailOnWaFailure?: boolean;
  /** Habilitar notificaciones internas en el dashboard */
  dashboardNotificationsEnabled?: boolean;
  /** Habilitar el popup y mensaje de bienvenida de WhatsApp (por defecto falso) */
  welcomeMessageEnabled?: boolean;
  /** Agrupar empresas por nombre (company_razonSocial) en lugar de por NIT */
  groupByRazonSocial?: boolean;
  /** Permitir subir imagenes en los productos */
  allowProductImageUpload?: boolean;
  /** Máximo de reuniones (pendientes o aceptadas) que un mismo par persona/empresa puede tener entre sí. null/0 = sin límite */
  maxMeetingsPerContact?: number | null;
  /** Máximo de reuniones que un asistente puede SOLICITAR según su rol (solo aplica si roleMode es "buyer_seller"). Cada rol es independiente; null/0/vacío = sin límite para ese rol. Los receptores nunca se cuentan ni se limitan por esta política. */
  maxMeetingsPerRole?: { comprador?: number | null; vendedor?: number | null } | null;
  /** Alcance de "maxMeetingsPerRole": "total" = acumulado en todo el evento, "day" = el conteo se reinicia cada día del evento (según la fecha del slot elegido) */
  maxMeetingsPerRoleScope?: "total" | "day";
  /** Habilita el sorteo por reuniones: el vendedor muestra un QR por reunión, el comprador lo escanea y gana un punto */
  raffleEnabled?: boolean;
  /** Si el comprador ve su propio conteo de puntos para el sorteo (solo aplica si raffleEnabled) */
  raffleShowPointsToAttendee?: boolean;
  /** Habilita el registro de visitas a stands: el stand muestra un QR fijo, el asistente lo escanea y queda como visitante */
  standVisitsEnabled?: boolean;
  /** Además del QR fijo del stand, permite que el vendedor escanee la credencial del comprador para registrar la visita (solo aplica si standVisitsEnabled) */
  standVisitAllowSellerScan?: boolean;
  /** Modo "Solo QR": el dashboard del asistente muestra únicamente su código de asistencia (sin tabs de reuniones, asistentes, empresas, etc). Pensado para eventos que solo usan la app para control de acceso/check-in. */
  qrOnlyModeEnabled?: boolean;
  /** "Registrar compañero" en Mi empresa: un representante crea la cuenta de otra persona
   * de su empresa (misma empresa y rol) sin cerrar sesión y le comparte su link /acceso
   * (RegisterColleagueModal.tsx). */
  colleagueRegistrationEnabled?: boolean;
  /** Solicitudes dirigidas a un representante: sus compañeros de empresa las ven en
   * "Solicitudes" ("Dirigida a X") y, pasadas `colleagueTakeoverAfterHours` sin respuesta
   * (0 = de inmediato), cualquiera puede tomarla (takeOverMeetingRequest en meetingSlotEngine). */
  colleagueTakeoverEnabled?: boolean;
  colleagueTakeoverAfterHours?: number;
  /** Plantilla de Meta (API v2) para los avisos informativos a compañeros de empresa
   * (solicitud/aceptación/rechazo/cancelación de la reunión de un compañero). Cuerpo:
   * {{1}} nombre del asesor, {{2}} evento, {{3}} texto del aviso; botón URL opcional
   * que recibe "event/<eventId>?ingresar=1". Sin plantilla, en v2 esos avisos solo
   * quedan como notificación in-app. */
  advisorNoticeTemplate?: { name: string; language: string } | null;
  /** Invitación de calendario por correo (Cloud Function onMeetingCalendarInvite →
   * wa-multi-session-backend /api/email/meeting-invite): al aceptarse una reunión cada
   * participante recibe un .ics que la agrega a su calendario. Una sola vez por reunión:
   * los cambios posteriores (horario, mesa, cancelación) no se reenvían. */
  calendarInvitesEnabled?: boolean;
  /** Lugar del evento que se muestra en la invitación y en la suscripción, junto a la mesa (ej. "Corferias, Pabellón 3") */
  calendarInvitesLocation?: string;
  /** Suscripción al calendario: botón "Sincronizar con mi calendario" en la Agenda que agrega
   * un feed iCalendar (Cloud Function calendarFeed) con las reuniones aceptadas del asistente;
   * su calendario lo actualiza solo (Google cada 12-24 h). El link usa users/{uid}.calendarFeedToken. */
  calendarFeedEnabled?: boolean;
  /** Búsqueda inteligente en Empresas y Asistentes (functions/smartSearch.js): índice por
   * empresa/asistente con embeddings (descripción, productos, sector, representantes), ordenado
   * en el servidor y combinado con la búsqueda exacta por palabras. Al activarla hay que
   * construir el índice desde el modal de políticas; después se mantiene solo. */
  smartSearchEnabled?: boolean;
  /** "¿Por qué este resultado?" en los resultados que aparecen solo por significado (Gemini, con caché) */
  smartSearchExplanationsEnabled?: boolean;
  /** Encuesta de resultados por empresa (src/utils/companySurvey.ts): modal obligatorio al
   * entrar al dashboard con dos preguntas (reuniones realizadas y valor de negocios en USD).
   * Una respuesta por empresa en events/{eventId}/companySurveys/{companyId}: cuando alguien
   * de la empresa responde (aquí o por el link de WhatsApp) deja de bloquear a los demás. */
  companySurveyEnabled?: boolean;
  /** Textos y público de la encuesta por empresa (ver CompanySurveyConfig) */
  companySurvey?: Partial<CompanySurveyConfig>;
  /** Recordatorio automático (Cloud Function sendPendingRequestReminders) a quienes tienen solicitudes "pending" por aceptar: directas (receiverId) o a su empresa (todos sus asesores). Un resumen por destinatario cada N horas. */
  pendingRemindersEnabled?: boolean;
  /** Horas mínimas entre recordatorios a un mismo destinatario */
  pendingRemindersEveryHours?: number;
  /** Solo cuenta solicitudes con al menos esta antigüedad (horas) */
  pendingRemindersMinAgeHours?: number;
  /** Ventana de envío en hora de Bogotá: [startHour, endHour) */
  pendingRemindersStartHour?: number;
  pendingRemindersEndHour?: number;
  /** Enviar por WhatsApp con la plantilla pendingRemindersTemplate (aprobada en Meta) */
  pendingRemindersWhatsapp?: boolean;
  pendingRemindersTemplate?: { name: string; language: string } | null;
  /** Enviar correo con el detalle de las solicitudes y enlaces para aceptar/rechazar */
  pendingRemindersEmail?: boolean;
  /** Recordatorio a ambos participantes N minutos antes de cada reunión aceptada
   * (Cloud Function sendMeetingReminders, functions/meetingReminders.js, cada 5 min) */
  meetingRemindersEnabled?: boolean;
  /** Minutos de anticipación (mínimo 5) */
  meetingRemindersMinutes?: number;
  meetingRemindersWhatsapp?: boolean;
  /** Plantilla de Meta; null = la predeterminada (notificacion_reunion_networking, dice "15 minutos") */
  meetingRemindersTemplate?: { name: string; language: string } | null;
  meetingRemindersEmail?: boolean;
  /** Casilla "No tengo empresa" en el paso de empresa del registro (Landing.jsx): la
   * empresa se arma con los datos de la persona (razón social = nombre, NIT = número de
   * documento), sin descripción ni logo. El doc de empresa y el asistente quedan con
   * `sinEmpresa: true`; en Empresas su tarjeta se ve como la de cualquier empresa. */
  noCompanyOptionEnabled?: boolean;
  /** Orden de la vista Empresas sin búsqueda: "alpha" (nombre) o "registration" (las
   * primeras en registrarse primero). Mi empresa siempre va arriba. */
  companiesOrder?: "alpha" | "registration";
  /** Mensaje en el dashboard (pop-up, una vez) a los primeros N asistentes que se registran
   * por el formulario público. functions/registrationNotices.js marca
   * users/{uid}.earlyRegistrantPosition; EarlyRegistrantNotice.tsx lo muestra. */
  earlyRegistrantsEnabled?: boolean;
  earlyRegistrantsCount?: number;
  /** Título y texto del mensaje; variables {nombre}, {evento}, {posicion}. Vacío = textos
   * por defecto (EARLY_REGISTRANT_DEFAULTS en EarlyRegistrantNotice.tsx). */
  earlyRegistrantsTitle?: string;
  earlyRegistrantsMessage?: string;
  /** Al registrarse alguien, si su compatibilidad con otro asistente supera el umbral, se
   * avisa a los dos por WhatsApp con un resumen del porqué (functions/registrationNotices.js). */
  compatibilityNoticesEnabled?: boolean;
  /** Umbral 0-100 (similitud de perfiles × 100) */
  compatibilityThreshold?: number;
  /** Máximo de parejas avisadas por cada registro (las más compatibles) */
  compatibilityMaxPerRegistration?: number;
  /** Máximo de avisos que puede recibir una misma persona en todo el evento */
  compatibilityMaxPerUser?: number;
  /** Cuerpo: {{1}} nombre, {{2}} evento, {{3}} contraparte, {{4}} empresa de la
   * contraparte, {{5}} resumen del porqué, {{6}} link de acceso */
  compatibilityTemplate?: { name: string; language: string } | null;
}

/** Campo de un formulario de encuesta (reutiliza el modelo de ConfigureSurveyModal) */
export interface EventSurveyField {
  name: string;
  label: string;
  type: "text" | "textarea" | "number" | "select" | "rating";
  required: boolean;
  options?: string[];
  isDefault?: boolean;
}

/** Encuesta de satisfacción global del evento (event.config.eventSurvey) */
export interface EventSurveyConfig {
  /** Mostrar u ocultar la sección de encuesta en el dashboard del asistente */
  enabled: boolean;
  title?: string;
  description?: string;
  fields: EventSurveyField[];
}

/** Empresa (events/{eventId}/companies/{nitNorm}) */
export interface Company {
  nitNorm: string;
  razonSocial: string;
  descripcion?: string;
  logoUrl?: string | null;
  fixedTable?: string | null;
  /** Agenda compartida: ningún representante de la empresa puede tener 2 citas
   *  a la misma hora, sin necesidad de tener mesa fija asignada (a diferencia
   *  de `fixedTable`, que también unifica la mesa física). */
  sharedAgenda?: boolean;
  /** País de la empresa (p. ej. "Colombia"/"Venezuela"). Hoy solo se puebla para
   *  eventos binacionales vía inferencia del código de teléfono de sus
   *  representantes; no es un campo de registro estándar. */
  pais?: string;
  /** Persona registrada con "No tengo empresa" (policy noCompanyOptionEnabled): la
   *  "empresa" es la propia persona (razón social = nombre, NIT = documento). */
  sinEmpresa?: boolean;
  createdAt?: any;
  updatedAt?: any;
}

/** Visita a un stand (events/{eventId}/companies/{nitNorm}/visits/{attendeeUid}) */
export interface StandVisit {
  id: string; // == attendeeId (el uid del asistente visitante es el ID del doc)
  attendeeId: string;
  attendeeName?: string;
  attendeeEmpresa?: string;
  visitedAt?: any;
}

/** Producto (events/{eventId}/products/{productId}) */
export interface Product {
  id: string;
  eventId: string;
  ownerUserId: string;
  ownerName?: string;
  ownerCompany?: string;
  ownerPhone?: string | null;
  companyId?: string | null;
  title: string;
  description: string;
  category?: string;
  imageUrl?: string | null;
  createdAt?: any;
  updatedAt?: any;
}

export const DEFAULT_POLICIES: EventPolicies = {
  roleMode: "open",
  tableMode: "pool",
  discoveryMode: "all",
  schedulingMode: "manual",
  sellerRedirectToProducts: false,
  forceBuyerRoleOnRegistration: false,
  forceSellerRoleOnRegistration: false,
  roleUrlParamEnabled: false,
  roleUrlParamName: "rol",
  roleUrlParamValues: { comprador: "comprador", vendedor: "vendedor" },
  cardFieldsConfig: {
    attendeeCard: ["empresa", "cargo", "correo", "descripcion", "interesPrincipal", "necesidad"],
    companyCard: ["cargo", "correo", "interesPrincipal", "necesidad"],
  },
  uiViewsEnabled: {
    chatbot: false,
    matches: true,
    attendees: true,
    companies: true,
    products: true
  },
  viewsOrder: ["chatbot", "matches", "attendees", "companies", "products", "activity", "survey"],
  whatsappApiVersion: "v1",
  autoReassignOnCancel: false,
  surveyBlockedFor: "none",
  surveyMode: "default",
  meetingConfirmationEnabled: false,
  standbyCheckInRequired: false,
  attendeeIdEnabled: false,
  whatsappNotificationsEnabled: true,
  fallbackEmailOnWaFailure: false,
  dashboardNotificationsEnabled: true,
  welcomeMessageEnabled: false,
  groupByRazonSocial: false,
  allowProductImageUpload: true,
  maxMeetingsPerContact: null,
  maxMeetingsPerRole: null,
  maxMeetingsPerRoleScope: "total",
  raffleEnabled: false,
  raffleShowPointsToAttendee: false,
  standVisitsEnabled: false,
  standVisitAllowSellerScan: false,
  qrOnlyModeEnabled: false,
  colleagueRegistrationEnabled: false,
  colleagueTakeoverEnabled: false,
  colleagueTakeoverAfterHours: 4,
  advisorNoticeTemplate: null,
  calendarInvitesEnabled: false,
  calendarInvitesLocation: "",
  calendarFeedEnabled: false,
  smartSearchEnabled: false,
  smartSearchExplanationsEnabled: false,
  companySurveyEnabled: false,
  pendingRemindersEnabled: false,
  pendingRemindersEveryHours: 12,
  pendingRemindersMinAgeHours: 2,
  pendingRemindersStartHour: 8,
  pendingRemindersEndHour: 20,
  pendingRemindersWhatsapp: true,
  pendingRemindersTemplate: null,
  pendingRemindersEmail: true,
  meetingRemindersEnabled: false,
  meetingRemindersMinutes: 15,
  meetingRemindersWhatsapp: true,
  meetingRemindersTemplate: null,
  meetingRemindersEmail: true,
  noCompanyOptionEnabled: false,
  companiesOrder: "alpha",
  earlyRegistrantsEnabled: false,
  earlyRegistrantsCount: 10,
  earlyRegistrantsTitle: "",
  earlyRegistrantsMessage: "",
  compatibilityNoticesEnabled: false,
  compatibilityThreshold: 75,
  compatibilityMaxPerRegistration: 3,
  compatibilityMaxPerUser: 5,
  compatibilityTemplate: null,
};
