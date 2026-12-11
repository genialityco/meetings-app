import {
  Grid,
  Card,
  Group,
  Avatar,
  Title,
  Text,
  Button,
  TextInput,
  Badge,
  Stack,
  Divider,
  Box,
  Image,
  Paper,
  ActionIcon,
  ScrollArea,
  UnstyledButton,
  ThemeIcon,
  useMantineTheme,
  rem,
  Loader,
  Tooltip,
  Select,
  Highlight,
  SegmentedControl,
  Affix,
  Transition,
} from "@mantine/core";
import { showNotification } from "@mantine/notifications";
import { useMediaQuery } from "@mantine/hooks";
import { useState, useMemo, useEffect, useLayoutEffect, useRef } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  IconSearch,
  IconX,
  IconId,
  IconBriefcase,
  IconMail,
  IconTargetArrow,
  IconBulb,
  IconUsers,
  IconBuildingStore,
  IconBuilding,
  IconFileDescription,
  IconPhone,
  IconSparkles,
  IconCircleCheck,
  IconCalendarEvent,
  IconInfoCircle,
  IconClockHour4,
  IconEdit,
  IconEye,
  IconMicrophone2,
} from "@tabler/icons-react";
import type { Assistant, Company, EventPolicies, MeetingContext } from "./types";
import MeetingRequestModal from "./MeetingRequestModal";
import { getTableLabel, buildPendingCompanyKeys, normCompanyKey } from "./meetingSlotEngine";
import { isCheckedInOnDay, resolveCheckInDay } from "../../utils/eventDays";
import { normalizeTipoAsistente, canDiscoverAttendee, getRoleDisplayLabel } from "../../utils/attendeeRole";
import { getFieldLabel } from "../../utils/attendeeFields";
import CompanyLinks from "./CompanyLinks";
import { buildAgendaLink } from "../../utils/agendaLink";
import { CardGridSkeleton } from "./DashboardSkeletons";
import { useSmartSearch } from "../../hooks/useSmartSearch";
import SmartSearchExplanation from "../../components/SmartSearchExplanation";
import SmartSearchSummary, { SUMMARY_MAX_RESULTS } from "../../components/SmartSearchSummary";
import { containsAllWords, EXACT_BONUS, highlightWords, normalizeSearchText, searchWords } from "../../utils/smartSearch";
import { useProgressiveList } from "../../hooks/useProgressiveList";
import ProgressiveListFooter from "../../components/ProgressiveListFooter";

const VECTOR_SEARCH_URL = "https://vectorsearch-6eaymlz5eq-uc.a.run.app";

const FIELD_ICONS: Record<string, any> = {
  empresa: IconBuildingStore,
  cargo: IconBriefcase,
  correo: IconMail,
  telefono: IconPhone,
  descripcion: IconFileDescription,
  interesPrincipal: IconTargetArrow,
  necesidad: IconBulb,
  cedula: IconId,
  tipoAsistente: IconUsers,
};

/** Formatea el valor de un campo para mostrar en card.
 *  - Arrays (multiselect): une con ", " y reemplaza __otro__ por el texto de {field}_otro */
function formatFieldValue(fieldName: string, data: any): string | null {
  const raw = data?.[fieldName];
  if (raw == null) return null;
  if (Array.isArray(raw)) {
    const otroText = data[`${fieldName}_otro`];
    const items = raw.map((v: string) =>
      v === "__otro__" && otroText ? otroText : v
    );
    return items.join(", ");
  }
  return String(raw);
}

/** Fila de un campo configurable (Sector, País, Descripción...) en el detalle de la
 * card de empresa. Clampea a 4 líneas y solo muestra "Ver más" si el texto realmente
 * se corta (medido en el DOM, no por cantidad de caracteres) — así una descripción
 * de exactamente 4 líneas no muestra el link de más. */
function CompanyDetailFieldRow({
  icon: Icon,
  label,
  value,
  color,
  highlightText,
}: {
  icon: any;
  label: string;
  value: string;
  color: string;
  highlightText?: string | string[];
}) {
  const [expanded, setExpanded] = useState(false);
  const [isTruncated, setIsTruncated] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const check = () => setIsTruncated(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, expanded]);

  return (
    <Group gap={8} wrap="nowrap" align="flex-start">
      <ThemeIcon variant="light" color={color} radius="xl" size={26} style={{ flexShrink: 0, marginTop: 2 }}>
        <Icon size={14} />
      </ThemeIcon>
      <Box style={{ minWidth: 0, flex: 1 }}>
        <Text ref={textRef} size="sm" lineClamp={expanded ? undefined : 4} style={{ whiteSpace: "pre-wrap" }}>
          <Text span fw={700}>{label}: </Text>
          {value && value.trim().length > 0 ? (
            <Highlight highlight={highlightText || ""} component="span" size="sm">
              {value}
            </Highlight>
          ) : (
            "No disponible"
          )}
        </Text>
        {(isTruncated || expanded) && (
          <Text
            size="xs"
            fw={600}
            c="blue"
            style={{ cursor: "pointer" }}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "Ver menos" : "Ver más"}
          </Text>
        )}
      </Box>
    </Group>
  );
}

/** Texto del badge de reunión ya agendada con la empresa: hora (y día si el evento es multi-día). */
// Color por rol para identificarlo de un vistazo (vendedor = expositor)
const ROLE_COLORS: Record<string, string> = { vendedor: "teal", comprador: "indigo" };

// Plural en español para las etiquetas de rol: "Expositor" -> "Expositores",
// "Asistente" -> "Asistentes", "Comprador" -> "Compradores"
const pluralizeEs = (word: string) => (/[aeiouáéíóú]$/i.test(word) ? `${word}s` : `${word}es`);

function meetingBadgeLabel(m: any, eventConfig: any): string {
  const time = String(m.timeSlot || "").split(" - ")[0];
  const multiDay = (eventConfig?.eventDates?.length || 0) > 1;
  if (multiDay && m.meetingDate) {
    const [, month, day] = String(m.meetingDate).split("-").map(Number);
    if (day && month) return `Reunión ${day}/${month} ${time}`.trim();
  }
  return time ? `Reunión ${time}` : "Reunión agendada";
}

interface CompaniesViewProps {
  /** Primera carga de empresas/asistentes en curso */
  loading?: boolean;
  filteredAssistants: Assistant[];
  // Lista sin filtrar (rol/interés): solo para reconstruir la tarjeta de la propia empresa.
  allAssistants?: Assistant[];
  companies: Company[];
  policies: EventPolicies;
  eventConfig?: any;
  solicitarReunionHabilitado: boolean;
  // Punto de entrada único para reuniones desde esta vista: sin advisorId, la
  // solicitud va a la empresa (compartida o menor-carga); con advisorId, es una
  // solicitud directa a esa persona (mismo flujo que cualquier solicitud individual).
  sendMeetingRequestToCompany?: (
    companyNit: string,
    context?: MeetingContext,
    advisorId?: string,
  ) => Promise<{ deferred: boolean } | void>;
  setAvatarModalOpened: (v: boolean) => void;
  setSelectedImage: (v: string | null) => void;
  currentUser: any;
  formFields: any[];
  cardFields: string[];
  affinityScores: Record<string, number>;
  highlightEntityId?: string;
  acceptedMeetings?: any[];
  // Solicitudes pendientes enviadas por el usuario: marcan la empresa como "Solicitud enviada"
  sentPendingRequests?: any[];
  participantsInfo?: Record<string, any>;
  myStandVisits?: Set<string>;
  /** Empresas que ya se presentaron en el escenario (destacado en vivo) */
  presentedIds?: Set<string>;
}

export default function CompaniesView({
  loading = false,
  filteredAssistants,
  allAssistants,
  companies,
  policies,
  eventConfig,
  solicitarReunionHabilitado,
  sendMeetingRequestToCompany,
  setAvatarModalOpened,
  setSelectedImage,
  currentUser,
  formFields,
  cardFields,
  affinityScores,
  highlightEntityId,
  acceptedMeetings,
  sentPendingRequests,
  participantsInfo,
  myStandVisits,
  presentedIds,
}: CompaniesViewProps) {
  const theme = useMantineTheme();
  const navigate = useNavigate();
  const { eventId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();

  // DashboardHeader abre "Editar perfil" (datos personales + empresa) con ?editProfile=1
  const openEditProfile = () => {
    const next = new URLSearchParams(searchParams);
    next.set("editProfile", "1");
    setSearchParams(next);
  };

  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [loadingCompany, setLoadingCompany] = useState<string | null>(null);
  const [selectedAssistantPerCompany, setSelectedAssistantPerCompany] =
    useState<Record<string, string | null>>({});
  const [searchTerm, setSearchTerm] = useState("");
  const [countryFilter, setCountryFilter] = useState<string | null>(null);
  // Filtro por rol de la empresa: "all" | "vendedor" (expositores) | "comprador" (asistentes)
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const isMobile = useMediaQuery("(max-width: 48em)");
  const [modalOpened, setModalOpened] = useState(false);
  const [selectedMeeting, setSelectedMeeting] = useState<{ assistant: Assistant; companyNit: string } | null>(null);
  const [companyModalOpened, setCompanyModalOpened] = useState(false);
  const [selectedCompanyRequest, setSelectedCompanyRequest] = useState<{ empresa: string; companyNit: string } | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const [vectorResults, setVectorResults] = useState<any[]>([]);
  const [isVectorSearching, setIsVectorSearching] = useState(false);
  const [hasSearchedVector, setHasSearchedVector] = useState(false);

  const myUid = currentUser?.uid;

  // Día de check-in vigente ("hoy" si es un día válido del evento, si no el primero),
  // para el indicador de presencia en la lista de representantes.
  const checkInDay = resolveCheckInDay(eventConfig, null);

  // Efecto para hacer scroll y resaltar la card cuando viene de notificación
  useEffect(() => {
    if (highlightEntityId) {
      setHighlightedId(highlightEntityId);
      
      setTimeout(() => {
        const element = document.getElementById(`company-card-${highlightEntityId}`);
        if (element) {
          element.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 300);

      // Remover el resaltado después de 8 segundos
      const timer = setTimeout(() => {
        setHighlightedId(null);
      }, 8000);

      return () => clearTimeout(timer);
    }
  }, [highlightEntityId]);

  // Map para evitar companies.find repetitivo
  const companiesByNit = useMemo(() => {
    const map = new Map<string, Company>();
    (companies || []).forEach((c) => {
      if (c?.nitNorm) map.set(c.nitNorm, c);
    });
    return map;
  }, [companies]);

  // filteredAssistants excluye al propio usuario y aplica el filtro de visibilidad por
  // rol (es la lista de "los demás"); aquí se reconstruye MI empresa para que la vea
  // tal como la ven quienes la descubren (según discoveryMode). P. ej. con "by_role"
  // esos son los de rol opuesto al mío, que no ven a los representantes de SU propio
  // rol: mis colegas del mismo rol (y los sin rol) sí aparecen; los de rol opuesto no.
  // Se ordena por createdAt (mismo orden que useDashboardData) para que el
  // representante que se muestra por defecto en la tarjeta sea el mismo.
  const assistantsWithMe = useMemo(() => {
    const me = currentUser?.data;
    if (!myUid || !me) return filteredAssistants;

    const companyKeyOf = (a: any) =>
      policies.groupByRazonSocial
        ? a.company_razonSocial || a.empresa || a.companyId
        : a.companyId;
    const myKey = companyKeyOf(me);
    // Sin empresa no hay tarjeta que mostrar (evita una tarjeta "Sin empresa" propia).
    if (!myKey) return filteredAssistants;

    // Roles que pueden descubrirme; un colega se muestra si al menos uno de ellos lo ve.
    const myTipo = normalizeTipoAsistente(me.tipoAsistente);
    const viewerTipos = (["comprador", "vendedor"] as const).filter((r) =>
      canDiscoverAttendee(policies.discoveryMode, r, myTipo),
    );
    const hiddenFromViewers = (a: any) =>
      !viewerTipos.some((r) => canDiscoverAttendee(policies.discoveryMode, r, a.tipoAsistente));

    const teammates = (allAssistants ?? filteredAssistants).filter(
      (a) => companyKeyOf(a) === myKey && !hiddenFromViewers(a),
    );
    const others = filteredAssistants.filter((a) => companyKeyOf(a) !== myKey);

    const createdMs = (a: any): number => {
      const c = a?.createdAt;
      if (!c) return Infinity;
      const ms = c.toMillis ? c.toMillis() : new Date(c).getTime();
      return Number.isNaN(ms) ? Infinity : ms;
    };
    return [...others, ...teammates, { ...me, id: myUid } as Assistant].sort((a, b) => {
      const x = createdMs(a);
      const y = createdMs(b);
      return x === y ? 0 : x < y ? -1 : 1;
    });
  }, [filteredAssistants, allAssistants, currentUser, myUid, policies.groupByRazonSocial, policies.discoveryMode]);

  // Campo "País" del formulario del evento (su name es dinámico, p. ej. custom_pas_8769):
  // se reconoce por la etiqueta. El registro lo guarda en el doc de empresa y en el usuario.
  const countryFieldName = useMemo(() => {
    const norm = (s: unknown) =>
      String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
    const field = (formFields || []).find(
      (f: any) => ["pais", "country"].includes(norm(f?.label)) || ["pais", "country"].includes(norm(f?.name)),
    );
    return (field?.name as string | undefined) || null;
  }, [formFields]);

  // Agrupar asistentes por empresa
  const companiesData = useMemo(() => {
    const grouped = new Map<string, Assistant[]>();

    assistantsWithMe.forEach((assistant) => {
      let companyKey = assistant.companyId;
      
      if (policies.groupByRazonSocial) {
         companyKey = assistant.company_razonSocial || assistant.empresa || companyKey;
      }

      companyKey = companyKey || (() => {
          const nitField = Object.keys(assistant).find((k) =>
            k.startsWith("custom_nit_"),
          );
          return nitField && (assistant as any)[nitField]
            ? String((assistant as any)[nitField])
                .split("-")[0]
                .toLowerCase()
            // Sin NIT/empresa: clave única por asistente para no mezclar
            // asistentes sin empresa entre sí en una sola tarjeta falsa.
            : `sin-empresa-${assistant.id}`;
        })();

      // Convert to string to avoid object keys issues if undefined
      const keyString = String(companyKey);

      if (!grouped.has(keyString)) grouped.set(keyString, []);
      grouped.get(keyString)!.push(assistant);
    });

    return Array.from(grouped.entries()).map(([keyStr, asistentes]) => {
      // Find the companyDoc by NIT just in case, but if grouped by razonSocial, it might not match perfectly by keyStr if it's not a NIT.
      // We look up by NIT using the first assistant's companyId
      const nitForLookup = asistentes[0]?.companyId || keyStr;
      const companyDoc = companiesByNit.get(nitForLookup);

      // Persona sin empresa ("No tengo empresa", o asistente sin companyId): su tarjeta
      // se muestra como la de cualquier empresa, con su nombre y su foto.
      const withoutCompanyKey = keyStr.startsWith("sin-empresa-");
      const personal =
        withoutCompanyKey ||
        companyDoc?.sinEmpresa === true ||
        asistentes.every((a: any) => a.sinEmpresa === true);

      const empresa =
        policies.groupByRazonSocial && !withoutCompanyKey
          ? keyStr
          : (companyDoc?.razonSocial ||
            asistentes[0]?.empresa?.trim() ||
            (personal ? asistentes[0]?.nombre?.trim() : "") ||
            "Sin empresa");

      // Orden de registro: creación del doc de empresa o, sin doc, el primer representante
      const toMs = (v: any): number => {
        if (!v) return Infinity;
        const ms = v.toMillis ? v.toMillis() : v.seconds ? v.seconds * 1000 : new Date(v).getTime();
        return Number.isNaN(ms) ? Infinity : ms;
      };
      const registeredAt = Math.min(
        toMs((companyDoc as any)?.createdAt),
        ...asistentes.map((a: any) => toMs(a.createdAt)),
      );

      // País: `pais` explícito del doc, si no el campo "País" del formulario en el doc
      // de empresa y, si tampoco está, el más común entre sus representantes.
      let pais: string | null = (companyDoc as any)?.pais || null;
      if (!pais && countryFieldName) {
        pais = String((companyDoc as any)?.[countryFieldName] || "").trim() || null;
        if (!pais) {
          const counts = new Map<string, number>();
          asistentes.forEach((a) => {
            const v = String((a as any)[countryFieldName] || "").trim();
            if (v) counts.set(v, (counts.get(v) || 0) + 1);
          });
          pais = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
        }
      }

      return {
        nit: keyStr, // Used as ID
        nitLookup: nitForLookup, // NIT real del doc de empresa (puede diferir de keyStr con groupByRazonSocial)
        empresa,
        logoUrl: companyDoc?.logoUrl || (personal ? asistentes[0]?.photoURL : null) || null,
        personal,
        registeredAt,
        fixedTable: companyDoc?.fixedTable || null,
        pais,
        asistentes,
        // Cualquier miembro de la empresa cuenta como "asesor" para la solicitud
        // dirigida a la empresa, sin importar su tipoAsistente (ver getCompanyAdvisors).
        hasAdvisor: asistentes.length > 0,
        // Empresa del propio usuario: se fija primero en la lista para que la encuentre
        // sin buscarla, con la etiqueta verde "Mi empresa".
        mine: asistentes.some((a) => a.id === myUid),
        // Empresas con al menos un representante que ya hizo check-in (cualquier
        // día) se muestran primero, para priorizar a quienes ya están en el evento.
        hasCheckedIn: asistentes.some(
          (a) => a.checkIns && Object.keys(a.checkIns).length > 0
        ),
        similarity: undefined as number | undefined,
      };
    });
  }, [assistantsWithMe, companiesByNit, policies.groupByRazonSocial, myUid, countryFieldName]);

  // Países de las empresas del evento (doc.pais o campo "País" del formulario). Se
  // listan los que tienen 2+ empresas; los demás (casos aislados) se agrupan en
  // "Otros países" para no llenar el selector. Sin países, el selector no se muestra.
  const OTHER_COUNTRIES = "__otros__";
  const { availableCountries, mainCountries } = useMemo(() => {
    const counts = new Map<string, number>();
    companiesData.forEach((c) => {
      if (c.pais) counts.set(c.pais, (counts.get(c.pais) || 0) + 1);
    });
    const main = [...counts.entries()].filter(([, n]) => n >= 2).map(([p]) => p)
      .sort((a, b) => a.localeCompare(b, "es"));
    const hasOthers = [...counts.values()].some((n) => n < 2);
    const options = main.map((p) => ({ value: p, label: p }));
    if (hasOthers) options.push({ value: OTHER_COUNTRIES, label: "Otros países" });
    return { availableCountries: options.length > 1 ? options : [], mainCountries: new Set(main) };
  }, [companiesData]);
  const matchesCountry = (pais: string | null) =>
    !countryFilter ||
    (countryFilter === OTHER_COUNTRIES ? !!pais && !mainCountries.has(pais) : pais === countryFilter);

  // Roles presentes en el listado: el filtro por rol solo se ofrece si hay
  // empresas de ambos roles (p. ej. un comprador que solo ve expositores no lo necesita).
  // Se excluye mi propia empresa: se muestra siempre (con mis colegas de mi rol) y haría
  // que un comprador que solo descubre expositores viera el filtro sin sentido.
  const availableRoles = useMemo(() => {
    const set = new Set<string>();
    companiesData.forEach((c) =>
      !c.mine && c.asistentes.forEach((a: any) => {
        const r = normalizeTipoAsistente(a.tipoAsistente);
        if (r) set.add(r);
      }),
    );
    return set;
  }, [companiesData]);
  const showRoleFilter = availableRoles.has("vendedor") && availableRoles.has("comprador");

  // Empresas por rol (respetando el filtro de país) para mostrar el conteo en cada opción
  const roleCounts = useMemo(() => {
    const counts = { all: 0, vendedor: 0, comprador: 0 };
    companiesData.forEach((c) => {
      if (!matchesCountry(c.pais)) return;
      counts.all++;
      const roles = new Set(c.asistentes.map((a: any) => normalizeTipoAsistente(a.tipoAsistente)));
      if (roles.has("vendedor")) counts.vendedor++;
      if (roles.has("comprador")) counts.comprador++;
    });
    return counts;
  }, [companiesData, countryFilter]);

  const sellerLabel = pluralizeEs(getRoleDisplayLabel(policies, "vendedor"));
  const buyerLabel = pluralizeEs(getRoleDisplayLabel(policies, "comprador"));
  const roleViewText =
    roleFilter === "vendedor"
      ? `Viendo ${sellerLabel}`
      : roleFilter === "comprador"
        ? `Viendo ${buyerLabel}`
        : `Viendo ${sellerLabel} y ${buyerLabel}`;
  const roleViewCount = roleCounts[roleFilter as keyof typeof roleCounts] ?? roleCounts.all;
  const roleViewColor = roleFilter === "all" ? "gray" : ROLE_COLORS[roleFilter];

  // Aviso flotante breve al cambiar el filtro (no al cargar la vista)
  const [roleToastVisible, setRoleToastVisible] = useState(false);
  const roleToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const changeRoleFilter = (value: string) => {
    setRoleFilter(value);
    setRoleToastVisible(true);
    if (roleToastTimer.current) clearTimeout(roleToastTimer.current);
    roleToastTimer.current = setTimeout(() => setRoleToastVisible(false), 2800);
  };
  useEffect(() => () => {
    if (roleToastTimer.current) clearTimeout(roleToastTimer.current);
  }, []);

  const companiesDataFiltered = useMemo(() => {
    return companiesData.filter((c) => {
      // La empresa propia no se muestra como tarjeta (se gestiona en "Mi empresa")
      if (c.mine) return false;
      if (!matchesCountry(c.pais)) return false;
      // Una empresa es "expositora"/"asistente" si tiene al menos un representante con ese rol
      if (showRoleFilter && roleFilter !== "all") {
        return c.asistentes.some((a: any) => normalizeTipoAsistente(a.tipoAsistente) === roleFilter);
      }
      return true;
    });
  }, [companiesData, countryFilter, roleFilter, showRoleFilter]);

  type CompanyMatch = (typeof companiesData)[number] & {
    _matchedAssistantId?: string;
    _similarity?: number;
    _isSemantic?: boolean;
    /** Doc del índice de búsqueda (companyId) con el mejor puntaje del grupo */
    _semanticId?: string;
  };

  // Reunión aceptada ya existente con cada empresa (por NIT o razón social),
  // para el badge "Reunión hh:mm" de la tarjeta.
  const meetingsByCompany = useMemo(() => {
    const map = new Map<string, any>();
    (acceptedMeetings || []).forEach((m: any) => {
      const otherId = m.requesterId === myUid ? m.receiverId : m.requesterId;
      const other = participantsInfo?.[otherId];
      const keys = new Set<string>();
      if (m.companyId) keys.add(String(m.companyId));
      const otherCompany = other?.companyId;
      if (otherCompany) keys.add(String(otherCompany));
      if (policies.groupByRazonSocial) {
        const razon = other?.company_razonSocial || other?.empresa;
        if (razon) keys.add(String(razon));
      }
      keys.forEach((k) => {
        if (!map.has(k)) map.set(k, m);
      });
    });
    return map;
  }, [acceptedMeetings, participantsInfo, myUid, policies.groupByRazonSocial]);

  // Empresas con una solicitud mía pendiente (a la empresa o a cualquiera de sus
  // representantes): la tarjeta muestra "Solicitud enviada" y no deja enviar otra.
  // Es por solicitante: un colega de mi empresa sí puede pedir su propia reunión.
  const pendingCompanyKeys = useMemo(() => {
    const byId = new Map<string, any>();
    assistantsWithMe.forEach((a) => byId.set(a.id, a));
    return buildPendingCompanyKeys(
      sentPendingRequests,
      myUid,
      (id) => byId.get(id) || participantsInfo?.[id],
      policies.groupByRazonSocial,
    );
  }, [sentPendingRequests, assistantsWithMe, participantsInfo, policies.groupByRazonSocial, myUid]);

  // Búsqueda inteligente (política smartSearchEnabled): índice por empresa con descripción,
  // productos y representantes, ordenado en el servidor. Sin la política, la búsqueda anterior
  // por representantes (vectorSearch).
  const smartEnabled = policies.smartSearchEnabled === true;
  const smart = useSmartSearch(eventId, "companies", searchTerm, smartEnabled);
  const semanticLoading = smartEnabled ? smart.loading : isVectorSearching;
  const semanticActive = smartEnabled ? smart.scores.size > 0 : vectorResults.length > 0;
  const highlightTerm = smartEnabled ? highlightWords(searchTerm) : searchTerm;

  // Búsqueda por vectores con debounce (búsqueda anterior, sin smartSearchEnabled)
  useEffect(() => {
    const trimmed = searchTerm.trim();

    if (smartEnabled || !trimmed || trimmed.length < 3) {
      setVectorResults([]);
      setHasSearchedVector(false);
      return;
    }

    const timeoutId = setTimeout(async () => {
      setIsVectorSearching(true);
      
      try {
        const response = await fetch(VECTOR_SEARCH_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          // Se buscan representantes (users.search_vector) y no empresas: los docs de
          // empresa no tienen vector generado de forma automática, mientras que cada
          // usuario lo recibe al crearse. Los resultados se agrupan luego por empresa.
          body: JSON.stringify({
            text: trimmed,
            category: "assistants",
            eventId: eventId,
            limit: 30,
            threshold: 0.3,
          }),
        });

        if (!response.ok) {
          throw new Error("Vector search failed");
        }

        const data = await response.json();

        if (data.results && data.results.length > 0) {
          setVectorResults(data.results);
        } else {
          setVectorResults([]);
        }
      } catch (error) {
        console.error("Vector search error:", error);
        setVectorResults([]);
      } finally {
        setIsVectorSearching(false);
        setHasSearchedVector(true);
      }
    }, 500);

    return () => clearTimeout(timeoutId);
  }, [searchTerm, eventId, smartEnabled]);

  // Filtrar por búsqueda
  const filtered = useMemo((): CompanyMatch[] => {
    const t = searchTerm.trim().toLowerCase();
    
    // Mi empresa primero; el resto en orden alfabético por nombre de empresa
    // (ignorando mayúsculas y tildes; "numeric" ordena "Grupo 2" antes que "Grupo 10").
    const byName = (a: any, b: any) => {
      if (a.mine !== b.mine) return a.mine ? -1 : 1;
      return String(a.empresa || "").trim().localeCompare(String(b.empresa || "").trim(), "es", {
        sensitivity: "base",
        numeric: true,
      });
    };

    if (!t) {
      // companiesOrder "registration": las primeras en registrarse primero (empate: nombre)
      const byRegistration = (a: any, b: any) => {
        if (a.mine !== b.mine) return a.mine ? -1 : 1;
        if (a.registeredAt !== b.registeredAt) return a.registeredAt < b.registeredAt ? -1 : 1;
        return byName(a, b);
      };
      return [...companiesDataFiltered].sort(
        policies.companiesOrder === "registration" ? byRegistration : byName,
      );
    }

    // Un representante coincide por nombre, cargo o cualquiera de los campos que la
    // card muestra (descripción, sector...), para que lo resaltado sea lo que se ve.
    const assistantMatches = (a: any) =>
      [a.nombre, a.cargo, ...cardFields.map((f) => formatFieldValue(f, a))].some(
        (v) => v && String(v).toLowerCase().includes(t),
      );

    // Al buscar se excluye la propia empresa del usuario: solo se fija arriba en la
    // lista sin búsqueda, en los resultados no aporta nada.
    const searchable = companiesDataFiltered.filter((c) => !c.mine);

    if (smartEnabled) {
      // Palabras significativas en cualquier orden, sin tildes; en el nombre pesan más que en un
      // representante. El orden es la afinidad por significado + ese bonus (ver EXACT_BONUS).
      const words = searchWords(searchTerm);
      const normalizedTerm = normalizeSearchText(searchTerm);
      const repMatches = (a: any) =>
        containsAllWords([a.nombre, a.cargo, ...cardFields.map((f) => formatFieldValue(f, a))].join(" "), words);
      const scored: Array<CompanyMatch & { _score: number }> = [];
      searchable.forEach((c) => {
        // Con groupByRazonSocial un grupo reúne varios NIT: cuenta el mejor.
        let semanticId: string | undefined;
        let semantic: number | undefined;
        new Set([c.nit, c.nitLookup, ...c.asistentes.map((a: any) => a.companyId)].filter(Boolean).map(String))
          .forEach((id) => {
            const s = smart.scores.get(id);
            if (s !== undefined && (semantic === undefined || s > semantic)) {
              semantic = s;
              semanticId = id;
            }
          });
        const nameMatch = containsAllWords(c.empresa, words) || (!!normalizedTerm && c.nit.includes(normalizedTerm));
        const matchedAssistant = c.asistentes.find(repMatches);
        let score: number | null = null;
        if (nameMatch || matchedAssistant) {
          score = (semantic ?? smart.cutoff) + (nameMatch ? EXACT_BONUS.name : EXACT_BONUS.other);
        } else if (semantic !== undefined && semantic >= smart.cutoff) {
          score = semantic;
        }
        if (score === null) return;
        scored.push({
          ...c,
          _score: score,
          _matchedAssistantId: matchedAssistant?.id,
          _similarity: semantic,
          // Solo por significado: nada resaltado lo justifica (puede pedir "¿Por qué?")
          _isSemantic: !nameMatch && !matchedAssistant,
          _semanticId: semanticId,
        });
      });
      return scored.sort((a, b) => b._score - a._score || byName(a, b));
    }

    const exactMatches: CompanyMatch[] = [];
    searchable.forEach((c) => {
      const matchedAssistant = c.asistentes.find(assistantMatches);
      const companyMatches = c.empresa.toLowerCase().includes(t) || c.nit.includes(t);
      if (companyMatches || matchedAssistant) {
        exactMatches.push({ ...c, _matchedAssistantId: matchedAssistant?.id });
      }
    });
    exactMatches.sort(byName);

    let semanticMatches: CompanyMatch[] = [];
    if (vectorResults.length > 0) {
      const exactIds = new Set(exactMatches.map((c) => c.nit));
      const byNit = new Map<string, CompanyMatch>();

      // vectorResults viene ordenado por similitud: el primer representante que
      // aparece de cada empresa es su mejor match.
      vectorResults.forEach((v) => {
        const found = searchable.find((c) => c.asistentes.some((a) => a.id === v.id));
        if (!found || exactIds.has(found.nit) || byNit.has(found.nit)) return;
        byNit.set(found.nit, {
          ...found,
          _similarity: v.similarity,
          _isSemantic: true,
          _matchedAssistantId: v.id,
        });
      });

      semanticMatches = Array.from(byNit.values());
    }

    return [...exactMatches, ...semanticMatches];
  }, [companiesDataFiltered, searchTerm, vectorResults, cardFields, smartEnabled, smart, policies.companiesOrder]);

  // Solo se dibujan las primeras tarjetas; más al hacer scroll (ver useProgressiveList)
  const progressive = useProgressiveList(filtered, {
    pageSize: 18,
    resetKey: `${searchTerm}|${countryFilter}|${roleFilter}`,
    getId: (c) => c.nit,
    revealId: highlightedId,
  });

  // Resumen general (arriba de la lista): solo cuando lo que se ve corresponde a la búsqueda ya
  // resuelta. Id de índice = companyId (nitNorm); con groupByRazonSocial, el NIT con mejor puntaje.
  const summaryIds = useMemo(
    () =>
      smartEnabled && policies.smartSearchExplanationsEnabled && !smart.loading && smart.query && smart.query === searchTerm.trim()
        ? filtered
            .slice(0, SUMMARY_MAX_RESULTS)
            .map((c) => String(c._semanticId || c.asistentes?.[0]?.companyId || c.nit))
        : [],
    [smartEnabled, policies.smartSearchExplanationsEnabled, smart.loading, smart.query, searchTerm, filtered],
  );

  const handleOpenModal = async (assistant: Assistant, companyNit: string) => {
    // Con "sin aceptación" (requester_picks), se salta el modal de mensaje: se
    // va directo al selector de horario (SlotModal, en Dashboard.tsx), que ya
    // incluye el mensaje opcional en el mismo paso.
    if (policies.schedulingMode === "requester_picks" && sendMeetingRequestToCompany) {
      setLoadingId(assistant.id);
      try {
        await sendMeetingRequestToCompany(companyNit, {}, assistant.id);
      } catch (e: any) {
        if (!e?.handled) showNotification({ title: "Error", message: "No se pudo iniciar la solicitud.", color: "red" });
      } finally {
        setLoadingId(null);
      }
      return;
    }
    setSelectedMeeting({ assistant, companyNit });
    setModalOpened(true);
  };

  const handleConfirmMeeting = async (message: string) => {
    if (!selectedMeeting || !sendMeetingRequestToCompany) return;

    const { assistant, companyNit } = selectedMeeting;
    setLoadingId(assistant.id);

    try {
      const result = await sendMeetingRequestToCompany(
        companyNit,
        { contextNote: message || `Reunión desde vista de empresa: ${assistant.empresa || ""}` },
        assistant.id,
      );

      if (!(result && (result as any).deferred)) {
        showNotification({
          title: "Solicitud enviada",
          message: `Solicitud enviada a ${assistant.nombre}${message ? ' con tu mensaje personalizado' : ''}.`,
          color: "teal",
        });
      }

      setModalOpened(false);
      setSelectedMeeting(null);
    } catch (e: any) {
      if (e?.handled) {
        setModalOpened(false);
        setSelectedMeeting(null);
      } else {
        showNotification({
          title: "Error",
          message: "No se pudo enviar la solicitud.",
          color: "red",
        });
      }
    } finally {
      setLoadingId(null);
    }
  };

  const handleSelectAssistant = (companyKey: string, assistantId: string) => {
    setSelectedAssistantPerCompany((prev) => ({
      ...prev,
      [companyKey]: prev[companyKey] === assistantId ? null : assistantId,
    }));
  };

  const handleOpenCompanyModal = async (empresa: string, companyNit: string) => {
    if (policies.schedulingMode === "requester_picks" && sendMeetingRequestToCompany) {
      setLoadingCompany(empresa);
      try {
        await sendMeetingRequestToCompany(companyNit, {});
      } catch (e: any) {
        if (!e?.handled) showNotification({ title: "Error", message: "No se pudo iniciar la solicitud.", color: "red" });
      } finally {
        setLoadingCompany(null);
      }
      return;
    }
    setSelectedCompanyRequest({ empresa, companyNit });
    setCompanyModalOpened(true);
  };

  const handleConfirmCompanyMeeting = async (message: string) => {
    if (!selectedCompanyRequest || !sendMeetingRequestToCompany) return;

    const { empresa, companyNit } = selectedCompanyRequest;
    setLoadingCompany(empresa);

    try {
      const result = await sendMeetingRequestToCompany(companyNit, {
        contextNote: message || `Reunión con empresa: ${empresa}`,
      });

      if (!(result && (result as any).deferred)) {
        showNotification({
          title: "Solicitud enviada",
          message: `Se envió la solicitud de reunión a ${empresa}.`,
          color: "teal",
        });
      }

      setCompanyModalOpened(false);
      setSelectedCompanyRequest(null);
    } catch (e: any) {
      if (e?.handled) {
        setCompanyModalOpened(false);
        setSelectedCompanyRequest(null);
      } else {
        showNotification({
          title: "Error",
          message: "No se pudo enviar la solicitud a la empresa.",
          color: "red",
        });
      }
    } finally {
      setLoadingCompany(null);
    }
  };

  const hasSearch = !!searchTerm.trim();

  return (
    <>
      <style>
        {`
          @keyframes pulse {
            0%, 100% {
              box-shadow: 0 0 20px rgba(20, 184, 166, 0.4);
            }
            50% {
              box-shadow: 0 0 30px rgba(20, 184, 166, 0.7);
            }
          }
          
          @keyframes fadeOut {
            from {
              opacity: 1;
            }
            to {
              opacity: 0;
            }
          }

          .company-card {
            transition: box-shadow 150ms ease, transform 150ms ease;
          }
          .company-card:hover {
            box-shadow: var(--mantine-shadow-md);
            transform: translateY(-2px);
          }
          .company-card .company-title:hover {
            color: var(--mantine-primary-color-filled);
          }
        `}
      </style>
    <Stack gap="md">
      {/* Search bar estilo “top” */}
      <Paper withBorder radius="lg" p="sm">
        <Group gap="xs">
          <TextInput
            placeholder="Ingresa aquí qué estás buscando en empresas y productos"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            leftSection={
              semanticLoading ? (
                <Loader size={16} />
              ) : semanticActive ? (
                <IconSparkles size={16} style={{ color: "var(--mantine-color-blue-6)" }} />
              ) : (
                <IconSearch size={16} />
              )
            }
            rightSection={
              hasSearch ? (
                <ActionIcon
                  variant="subtle"
                  onClick={() => setSearchTerm("")}
                  aria-label="Limpiar"
                >
                  <IconX size={16} />
                </ActionIcon>
              ) : null
            }
            radius="md"
            style={{ flex: 1 }}
          />
          {availableCountries.length > 0 && (
            <Select
              placeholder="Todos los países"
              data={availableCountries}
              value={countryFilter}
              onChange={setCountryFilter}
              clearable
              radius="md"
              style={{ width: 200 }}
            />
          )}
        </Group>
        {showRoleFilter && (
          <Box mt="sm">
            <Group justify="space-between" mb={6} gap="xs">
              <Text size="sm" fw={700}>
                Mostrar empresas
              </Text>
              {/* Indicador permanente de qué se está viendo */}
              <Group gap={6} wrap="nowrap">
                <Box
                  w={8}
                  h={8}
                  style={{ borderRadius: "50%", background: `var(--mantine-color-${roleViewColor}-6)` }}
                />
                <Text size="sm" c={`${roleViewColor}.7`} fw={600}>
                  {roleViewText} · {roleViewCount}
                </Text>
              </Group>
            </Group>
            <SegmentedControl
              fullWidth
              size={isMobile ? "xs" : "md"}
              radius="md"
              color={roleViewColor}
              value={roleFilter}
              onChange={changeRoleFilter}
              data={[
                { value: "all", label: `Todas (${roleCounts.all})` },
                { value: "vendedor", label: `${sellerLabel} (${roleCounts.vendedor})` },
                { value: "comprador", label: `${buyerLabel} (${roleCounts.comprador})` },
              ]}
            />
          </Box>
        )}
      </Paper>

      {/* Aviso flotante breve al cambiar el filtro de rol */}
      <Affix position={{ bottom: 24, left: 0, right: 0 }} style={{ pointerEvents: "none" }}>
        <Transition transition="slide-up" mounted={showRoleFilter && roleToastVisible} duration={200}>
          {(styles) => (
            <Group justify="center" style={styles}>
              <Paper
                shadow="md"
                radius="xl"
                px="lg"
                py={8}
                style={{
                  background: `var(--mantine-color-${roleViewColor}-filled)`,
                  color: "white",
                }}
              >
                <Text size="sm" fw={700} c="white">
                  {roleViewText} · {roleViewCount} {roleViewCount === 1 ? "empresa" : "empresas"}
                </Text>
              </Paper>
            </Group>
          )}
        </Transition>
      </Affix>

      {eventId && summaryIds.length > 0 && (
        <SmartSearchSummary eventId={eventId} kind="companies" query={smart.query} ids={summaryIds} />
      )}

      {loading ? (
        <CardGridSkeleton label="Cargando empresas…" />
      ) : (
      <>
      <Grid gutter="sm">
        {filtered.length > 0 ? (
          progressive.visible.map(({ nit, nitLookup, empresa, logoUrl, fixedTable, pais, asistentes, hasAdvisor, mine, personal, _similarity, _isSemantic, _matchedAssistantId, _semanticId }) => {
            const companyKey = nit; // clave estable
            const selectedId = selectedAssistantPerCompany[companyKey];
            // Asistente sin companyId (clave "sin-empresa-<uid>"): no tiene página de empresa
            const canOpenLanding = nit !== "sin-nit" && !nit.startsWith("sin-empresa-");

            const visited =
              policies.standVisitsEnabled === true &&
              !!(myStandVisits?.has(nitLookup) || myStandVisits?.has(nit));
            const companyMeeting =
              meetingsByCompany.get(nit) || (nitLookup ? meetingsByCompany.get(nitLookup) : undefined);
            const requestPending =
              !mine &&
              (pendingCompanyKeys.has(normCompanyKey(nit)) ||
                (!!nitLookup && pendingCompanyKeys.has(normCompanyKey(nitLookup))));

            // si no hay seleccionado, por defecto el que coincidió con la búsqueda, o el primero
            const selectedAssistant =
              asistentes.find((a) => a.id === selectedId) ||
              asistentes.find((a) => a.id === _matchedAssistantId) ||
              asistentes[0];

            // Verificar si tiene similarity score (viene de búsqueda por vectores)
            const hasSimilarity = _isSemantic && typeof _similarity === 'number';
            const similarityScore = hasSimilarity ? Math.round(_similarity * 100) : null;

            // Verificar si esta card debe ser resaltada (usando el estado temporal)
            const isHighlighted = highlightedId === nit;

            return (
              <Grid.Col span={{ base: 12, md: 6, lg: 4 }} key={companyKey}>
                <Card
                  id={`company-card-${nit}`}
                  className="company-card"
                  withBorder
                  radius="xl"
                  padding="md"
                  shadow="sm"
                  style={{
                    height: "100%",
                    position: "relative",
                    border: isHighlighted
                      ? "3px solid var(--mantine-color-teal-5)"
                      : mine
                        ? "2px solid var(--mantine-color-green-5)"
                        : undefined,
                    boxShadow: isHighlighted ? "0 0 20px rgba(20, 184, 166, 0.4)" : undefined,
                    animation: isHighlighted ? "pulse 2s ease-in-out 3" : undefined,
                  }}
                >
                  {/* Tarjeta propia: aviso de que es una vista previa de cómo la ven los demás */}
                  {mine && (
                    <Paper
                      radius="md"
                      p="sm"
                      mb="md"
                      style={{
                        background: "var(--mantine-color-green-0)",
                        border: "1px solid var(--mantine-color-green-2)",
                      }}
                    >
                      <Group gap="sm" wrap="nowrap" align="flex-start">
                        <ThemeIcon color="green" variant="filled" radius="xl" size={30} style={{ flexShrink: 0 }}>
                          <IconEye size={17} />
                        </ThemeIcon>
                        <Box style={{ minWidth: 0 }}>
                          <Text fw={700} size="sm" c="green.9">
                            {personal ? "Así te ven los demás asistentes" : "Así ven tu empresa los demás asistentes"}
                          </Text>
                          <Text size="xs" c="green.9" style={{ opacity: 0.85 }}>
                            Revisa que tu información esté completa y actualizada.{" "}
                            <Text
                              span
                              size="xs"
                              fw={700}
                              c="green.8"
                              td="underline"
                              style={{ cursor: "pointer" }}
                              onClick={openEditProfile}
                            >
                              Editar ahora
                            </Text>
                          </Text>
                        </Box>
                      </Group>
                    </Paper>
                  )}

                  {/* Badge de concordancia. Con la búsqueda inteligente el coseno no es un
                      porcentaje legible (todo cae en ~0.6–0.8): solo se marca "Relacionada". */}
                  {smartEnabled && _isSemantic && (
                    <Badge
                      variant="gradient"
                      gradient={{ from: "blue", to: "cyan", deg: 90 }}
                      size="sm"
                      radius="md"
                      leftSection={<IconSparkles size={12} />}
                      style={{ position: "absolute", top: 40, right: 16, zIndex: 1 }}
                    >
                      Relacionada
                    </Badge>
                  )}
                  {!smartEnabled && hasSimilarity && (
                    <Badge
                      variant="gradient"
                      gradient={{ from: 'blue', to: 'cyan', deg: 90 }}
                      size="sm"
                      radius="md"
                      style={{
                        position: "absolute",
                        top: 40,
                        right: 16,
                        zIndex: 1,
                      }}
                    >
                      {similarityScore}% match
                    </Badge>
                  )}

                  {/* Badge NUEVO cuando está resaltado */}
                  {isHighlighted && (
                    <Badge
                      variant="filled"
                      color="teal"
                      size="lg"
                      radius="md"
                      style={{
                        position: "absolute",
                        top: 10,
                        left: 10,
                        zIndex: 2,
                        fontWeight: 700,
                      }}
                    >
                      ¡NUEVO!
                    </Badge>
                  )}

                  {/* HEADER: logo centrado arriba; debajo, nombre a la izquierda y badges a la derecha */}
                  <Group justify="center">
                      <Box
                        onClick={
                          canOpenLanding && eventId
                            ? () => navigate(`/dashboard/${eventId}/company/${nit}`)
                            : undefined
                        }
                        style={{
                          position: "relative",
                          width: "50%",
                          aspectRatio: "1 / 1",
                          borderRadius: "var(--mantine-radius-xl)",
                          overflow: "hidden",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: canOpenLanding ? "pointer" : undefined,
                          backgroundColor: logoUrl
                            ? undefined
                            : `var(--mantine-color-${theme.primaryColor}-6)`,
                        }}
                      >
                        {logoUrl ? (
                          // position:absolute en vez de hijo flex al 100%: la clase
                          // base de Mantine para <Image> trae flex:0, que rompe el
                          // llenado/centrado del logo dentro de un contenedor flex.
                          <Image
                            loading="lazy"
                            src={logoUrl}
                            alt={empresa}
                            fit="contain"
                            style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
                          />
                        ) : (
                          <Text size="40px" fw={700} c="white">
                            {empresa?.[0]?.toUpperCase()}
                          </Text>
                        )}
                      </Box>
                  </Group>

                  <Group justify="space-between" align="flex-start" wrap="nowrap" gap="md" mt="sm">
                      <Box style={{ minWidth: 0, flex: "1 1 50%", textAlign: "left" }}>
                        <Title
                          order={5}
                          lineClamp={2}
                          className="company-title"
                          style={{
                            letterSpacing: rem(0.2),
                            cursor: canOpenLanding ? "pointer" : undefined,
                            textDecoration: canOpenLanding ? "underline" : undefined,
                            textDecorationColor: "var(--mantine-color-dimmed)",
                            transition: "color 120ms ease",
                          }}
                          onClick={
                            canOpenLanding && eventId
                              ? () => navigate(`/dashboard/${eventId}/company/${nit}`)
                              : undefined
                          }
                        >
                          <Highlight highlight={highlightTerm} component="span" inherit>
                            {empresa}
                          </Highlight>
                        </Title>
                        {/* Rol de la empresa (según sus representantes), grande para
                            identificar de un vistazo si es expositor o asistente */}
                        {(() => {
                          const roles = Array.from(
                            new Set(asistentes.map((a) => normalizeTipoAsistente(a.tipoAsistente)).filter(Boolean)),
                          ).sort((a, b) => (a === "vendedor" ? -1 : b === "vendedor" ? 1 : 0));
                          if (!roles.length) return null;
                          return (
                            <Group gap={6} mt={8}>
                              {roles.map((rol) => (
                                <Badge
                                  key={rol}
                                  size="lg"
                                  variant="filled"
                                  radius="sm"
                                  color={ROLE_COLORS[rol]}
                                  style={{ letterSpacing: rem(0.5) }}
                                >
                                  {getRoleDisplayLabel(policies, rol)}
                                </Badge>
                              ))}
                            </Group>
                          );
                        })()}
                      </Box>

                    <Stack gap={6} align="flex-end" style={{ flex: "1 1 50%" }}>
                      {mine && (
                        <Badge
                          variant="filled"
                          color="green"
                          radius="xl"
                          leftSection={<IconBuilding size={12} />}
                        >
                          {personal ? "Mi perfil" : "Mi empresa"}
                        </Badge>
                      )}

                      <Badge
                        variant="light"
                        color={theme.primaryColor}
                        radius="xl"
                        style={{
                          cursor: canOpenLanding && eventId ? "pointer" : undefined,
                        }}
                        onClick={
                          canOpenLanding && eventId
                            ? () => navigate(`/dashboard/${eventId}/company/${nit}`)
                            : undefined
                        }
                      >
                        <Group gap={6} wrap="nowrap">
                          <IconUsers size={14} />
                          <span>
                            {asistentes.length}{" "}
                            {asistentes.length !== 1 ? "asistentes" : "asistente"}
                          </span>
                        </Group>
                      </Badge>

                      {fixedTable && (
                        <Badge variant="light" color="green" radius="xl">
                          {getTableLabel(fixedTable, eventConfig?.tableNames)}
                        </Badge>
                      )}

                      {pais && (
                        <Badge variant="light" color="gray" radius="xl">
                          {pais}
                        </Badge>
                      )}

                      {(presentedIds?.has(nit) || (!!nitLookup && presentedIds?.has(nitLookup))) && (
                        <Badge variant="light" color="red" radius="xl" leftSection={<IconMicrophone2 size={12} />}>
                          Se presentó
                        </Badge>
                      )}

                      {visited && (
                        <Badge
                          variant="light"
                          color="teal"
                          radius="xl"
                          leftSection={<IconCircleCheck size={12} />}
                        >
                          Visitado
                        </Badge>
                      )}

                      {companyMeeting && (
                        <Badge
                          component="button"
                          type="button"
                          variant="light"
                          color="blue"
                          radius="xl"
                          leftSection={<IconCalendarEvent size={12} />}
                          title="Ver en mi agenda"
                          style={{ cursor: "pointer", border: "none" }}
                          onClick={(e: React.MouseEvent) => {
                            e.stopPropagation();
                            navigate(buildAgendaLink(eventId || "", companyMeeting));
                          }}
                        >
                          {meetingBadgeLabel(companyMeeting, eventConfig)}
                        </Badge>
                      )}

                      {requestPending && (
                        <Badge
                          variant="light"
                          color="orange"
                          radius="xl"
                          leftSection={<IconClockHour4 size={12} />}
                        >
                          Solicitud enviada
                        </Badge>
                      )}
                    </Stack>
                  </Group>

                  {smartEnabled && policies.smartSearchExplanationsEnabled && _isSemantic && _semanticId && eventId && (
                    <Box mt="sm">
                      <SmartSearchExplanation
                        eventId={eventId}
                        kind="companies"
                        id={_semanticId}
                        query={smart.query}
                      />
                    </Box>
                  )}

                  <Box mt="sm">
                    <CompanyLinks compact formFields={formFields} representatives={asistentes} />
                  </Box>

                  <Divider my="md" />

                  {/* Lista de reps (compacta y bonita) */}
                  {(
                    <Stack gap="xs">
                      <Text size="xs" c="dimmed" fw={600}>
                        {personal ? "Contacto" : "Representantes"}
                      </Text>

                      <ScrollArea  type="auto" >
                        <Stack gap={8} pr="xs">
                          {asistentes.map((a) => {
                            const active = selectedAssistant?.id === a.id;
                            const rol = normalizeTipoAsistente(a.tipoAsistente);

                            return (
                              <UnstyledButton
                                key={a.id}
                                onClick={() => handleSelectAssistant(companyKey, a.id)}
                                style={{
                                  width: "100%",
                                  borderRadius: theme.radius.md,
                                  padding: rem(10),
                                  transition: "background 120ms ease, box-shadow 120ms ease",
                                  background: active
                                    ? `var(--mantine-color-${theme.primaryColor}-0)`
                                    : "transparent",
                                  border: active
                                    ? `1.5px solid var(--mantine-color-${theme.primaryColor}-4)`
                                    : "1.5px solid transparent",
                                }}
                              >
                                <Group gap="sm" wrap="nowrap">
                                  <Avatar
                                    imageProps={{ loading: "lazy" }}
                                    src={a.photoURL}
                                    radius="xl"
                                    size={32}
                                    color={active ? theme.primaryColor : "gray"}
                                  >
                                    {(a.nombre || "A")[0]?.toUpperCase()}
                                  </Avatar>
                                  <Box style={{ minWidth: 0, flex: 1 }}>
                                    <Text size="sm" fw={600} lineClamp={1}>
                                      <Highlight highlight={highlightTerm} component="span" inherit>
                                        {a.nombre || "Sin nombre"}
                                      </Highlight>
                                      {a.id === myUid && (
                                        <Text span size="xs" fw={700} c="green.7" ml={6}>
                                          (Tú)
                                        </Text>
                                      )}
                                    </Text>
                                    {/* El cargo se trunca solo; el rol siempre queda visible como etiqueta de color */}
                                    <Group gap={6} wrap="nowrap" mt={2}>
                                      {rol && (
                                        <Badge
                                          size="sm"
                                          variant="light"
                                          radius="sm"
                                          color={ROLE_COLORS[rol]}
                                          style={{ flexShrink: 0 }}
                                        >
                                          {getRoleDisplayLabel(policies, rol)}
                                        </Badge>
                                      )}
                                      <Text size="xs" c="dimmed" lineClamp={1} style={{ minWidth: 0 }}>
                                        <Highlight highlight={highlightTerm} component="span" inherit>
                                          {a.cargo || "Representante"}
                                        </Highlight>
                                      </Text>
                                    </Group>
                                  </Box>
                                  {/* Indicador de presencia: solo se marca cuando SÍ hizo
                                      check-in, para no ensuciar la lista con un badge
                                      negativo en cada representante ausente. */}
                                  {isCheckedInOnDay(a, checkInDay) && (
                                    <Tooltip label="Hizo check-in, está en el evento" withArrow>
                                      <ThemeIcon size={16} radius="xl" color="green" variant="filled" style={{ flexShrink: 0 }}>
                                        <IconCircleCheck size={11} />
                                      </ThemeIcon>
                                    </Tooltip>
                                  )}
                                </Group>
                              </UnstyledButton>
                            );
                          })}
                        </Stack>
                      </ScrollArea>
                    </Stack>
                  )}

                  {/* Detalle del representante - campos configurables */}
                  <Stack gap={8} mt="md">
                    {cardFields.map((fieldName) => {
                      const fieldDef = formFields.find((f: any) => f.name === fieldName);
                      // Respetar condición showWhen: no mostrar si el representante no cumple
                      if (fieldDef?.showWhen) {
                        const parentValue = selectedAssistant?.[fieldDef.showWhen.field];
                        const allowed = fieldDef.showWhen.value as string[];
                        if (!parentValue || !allowed.includes(parentValue)) return null;
                      }
                      const label = fieldDef
                        ? getFieldLabel(fieldDef, selectedAssistant?.tipoAsistente)
                        : fieldName;
                      const Icon = FIELD_ICONS[fieldName] || IconFileDescription;
                      const value = formatFieldValue(fieldName, selectedAssistant) || "";
                      return (
                        <CompanyDetailFieldRow
                          // Incluye el id del representante seleccionado: al cambiar de
                          // representante en la lista, remonta la fila (en vez de solo
                          // actualizar el valor) para que "Ver más" no quede expandido
                          // con el dato de otra persona.
                          key={`${fieldName}-${selectedAssistant?.id}`}
                          icon={Icon}
                          label={label}
                          value={value}
                          color={theme.primaryColor}
                          highlightText={highlightTerm}
                        />
                      );
                    })}
                  </Stack>

                  {/* Tarjeta propia: en lugar de solicitar reunión (no se permite consigo
                      mismo ni con la propia empresa), acceso directo a editar los datos. */}
                  {mine ? (
                    <>
                      <Button
                        fullWidth
                        mt="md"
                        radius="md"
                        size="md"
                        color="green"
                        leftSection={<IconEdit size={18} />}
                        onClick={openEditProfile}
                      >
                        {personal ? "Editar mis datos" : "Editar mi empresa y mis datos"}
                      </Button>
                      {canOpenLanding && eventId && (
                        <Button
                          fullWidth
                          mt="xs"
                          radius="md"
                          variant="subtle"
                          color="green"
                          leftSection={<IconInfoCircle size={16} />}
                          onClick={() => navigate(`/dashboard/${eventId}/company/${nit}`)}
                        >
                          {personal ? "Ver mi página" : "Ver la página de mi empresa"}
                        </Button>
                      )}
                    </>
                  ) : (
                  <>
                  {/* Ver más info de la empresa */}
                  {canOpenLanding && eventId && (
                    <Button
                      fullWidth
                      mt="md"
                      radius="md"
                      variant="outline"
                      color={theme.primaryColor}
                      leftSection={<IconInfoCircle size={16} />}
                      onClick={() => navigate(`/dashboard/${eventId}/company/${nit}`)}
                    >
                      {personal ? "Ver más información" : "Ver más info de la empresa"}
                    </Button>
                  )}

                  {/* Ya hay una solicitud mía pendiente con esta empresa: no se permite otra */}
                  {requestPending ? (
                    <Paper
                      mt="md"
                      radius="md"
                      p="sm"
                      style={{
                        background: "var(--mantine-color-orange-0)",
                        border: "1px solid var(--mantine-color-orange-2)",
                      }}
                    >
                      <Group gap="sm" wrap="nowrap">
                        <ThemeIcon color="orange" variant="light" radius="xl" size={30} style={{ flexShrink: 0 }}>
                          <IconClockHour4 size={17} />
                        </ThemeIcon>
                        <Box style={{ minWidth: 0 }}>
                          <Text fw={700} size="sm" c="orange.9">
                            Solicitud enviada
                          </Text>
                          <Text size="xs" c="orange.9" style={{ opacity: 0.85 }}>
                            {personal
                              ? "Pendiente por aceptar. Te avisaremos cuando responda."
                              : "Pendiente por aceptar. Te avisaremos cuando la empresa responda."}
                          </Text>
                        </Box>
                      </Group>
                    </Paper>
                  ) : (
                  <>
                  {/* CTA grande abajo: oculto si solo hay un representante, ya que
                      en ese caso "Solicitar reunión a la empresa" cubre el mismo caso. */}
                  {(asistentes.length > 1 || personal) && (
                    <Button
                      fullWidth
                      mt="md"
                      radius="md"
                      size="md"
                      color={theme.primaryColor}
                      onClick={() => handleOpenModal(selectedAssistant, nit)}
                      disabled={
                        !solicitarReunionHabilitado ||
                        loadingId === selectedAssistant?.id ||
                        selectedAssistant?.id === myUid
                      }
                      loading={loadingId === selectedAssistant?.id}
                    >
                      {!solicitarReunionHabilitado
                        ? "Solicitudes deshabilitadas"
                        : selectedAssistant?.id === myUid
                          ? "Tu perfil"
                          : `Solicitar reunión a ${selectedAssistant?.nombre || "..."}`}
                    </Button>
                  )}

                  {/* CTA de solicitud dirigida a la empresa (cualquier asesor la puede reclamar).
                      Oculto si la empresa no tiene ningún vendedor registrado: sin eso, no hay
                      a quién enviarle la solicitud. */}
                  {/* Persona sin empresa: la solicitud va directo a ella (botón de arriba) */}
                  {canOpenLanding && !personal && sendMeetingRequestToCompany && hasAdvisor && (
                    <Button
                      fullWidth
                      mt="xs"
                      radius="md"
                      variant="light"
                      color={theme.primaryColor}
                      onClick={() => handleOpenCompanyModal(empresa, nit)}
                      disabled={
                        !solicitarReunionHabilitado ||
                        loadingCompany === empresa ||
                        asistentes.some((a) => a.id === myUid)
                      }
                      loading={loadingCompany === empresa}
                    >
                      Solicitar reunión a la empresa
                    </Button>
                  )}
                  </>
                  )}
                  </>
                  )}
                </Card>
              </Grid.Col>
            );
          })
        ) : (
          <Grid.Col span={12}>
            <Text c="dimmed">No se encontraron empresas para este evento.</Text>
          </Grid.Col>
        )}
      </Grid>
      <ProgressiveListFooter
        sentinelRef={progressive.sentinelRef}
        hasMore={progressive.hasMore}
        shown={progressive.shown}
        total={progressive.total}
        onMore={progressive.showMore}
        label="empresas"
      />
      </>
      )}

      {/* Modal de solicitud de reunión */}
      <MeetingRequestModal
        opened={modalOpened}
        recipientName={selectedMeeting?.assistant.nombre || ""}
        recipientType="empresa"
        contextInfo={selectedMeeting?.assistant.empresa}
        onCancel={() => {
          setModalOpened(false);
          setSelectedMeeting(null);
        }}
        onConfirm={handleConfirmMeeting}
        loading={loadingId === selectedMeeting?.assistant.id}
      />

      {/* Modal de solicitud dirigida a la empresa */}
      <MeetingRequestModal
        opened={companyModalOpened}
        recipientName={selectedCompanyRequest?.empresa || ""}
        recipientType="empresa"
        onCancel={() => {
          setCompanyModalOpened(false);
          setSelectedCompanyRequest(null);
        }}
        onConfirm={handleConfirmCompanyMeeting}
        loading={loadingCompany === selectedCompanyRequest?.empresa}
      />
    </Stack>
    </>
  );
}
