import {
  Grid,
  Card,
  Group,
  Avatar,
  Title,
  Text,
  Button,
  TextInput,
  Select,
  Alert,
  Stack,
  Divider,
  Paper,
  ActionIcon,
  ThemeIcon,
  Box,
  useMantineTheme,
  Badge,
  Loader,
  Highlight,
} from "@mantine/core";
import { showNotification } from "@mantine/notifications";
import { useState, useMemo, useEffect } from "react";
import {
  IconSearch,
  IconX,
  IconBuildingStore,
  IconBriefcase,
  IconMail,
  IconFileDescription,
  IconTargetArrow,
  IconBulb,
  IconCalendarCheck,
  IconPhone,
  IconId,
  IconUsers,
  IconHeart,
  IconFileTypePdf,
  IconSparkles,
  IconEye,
  IconMicrophone2,
} from "@tabler/icons-react";
import type { Assistant, EventPolicies } from "./types";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import MeetingRequestModal from "./MeetingRequestModal";
import { normalizeTipoAsistente, isVendedor, isComprador } from "../../utils/attendeeRole";
import { getFieldLabel } from "../../utils/attendeeFields";
import { CardGridSkeleton } from "./DashboardSkeletons";
import { useSmartSearch } from "../../hooks/useSmartSearch";
import SmartSearchExplanation from "../../components/SmartSearchExplanation";
import SmartSearchSummary, { SUMMARY_MAX_RESULTS } from "../../components/SmartSearchSummary";
import { containsAllWords, EXACT_BONUS, highlightWords, searchWords } from "../../utils/smartSearch";
import { useProgressiveList } from "../../hooks/useProgressiveList";
import ProgressiveListFooter from "../../components/ProgressiveListFooter";

interface MeetingContext {
  contextNote?: string;
}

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
  const raw = data[fieldName];
  if (raw == null) return null;
  if (Array.isArray(raw)) {
    const otroText = data[`${fieldName}_otro`];
    const items = raw
      .filter((v: string) => v !== "__otro__") // Filtrar __otro__
      .map((v: string) => v);
    
    // Si hay texto en el campo _otro, agregarlo
    if (otroText && raw.includes("__otro__")) {
      items.push(otroText);
    }
    
    return items.length > 0 ? items.join(", ") : null;
  }
  return String(raw);
}

interface AttendeesViewProps {
  /** Primera carga de asistentes en curso */
  loading?: boolean;
  filteredAssistants: Assistant[];
  showOnlyToday: boolean;
  setShowOnlyToday: (v: any) => void;
  filterByRole: boolean;
  setFilterByRole: (v: any) => void;
  interestOptions: { value: string; label: string }[];
  interestFilter: string | null;
  setInterestFilter: (v: string | null) => void;
  eventConfig: any;
  policies?: EventPolicies;
  solicitarReunionHabilitado: boolean;
  sendMeetingRequest: (
    id: string,
    phone: string,
    context?: MeetingContext,
  ) => Promise<void>;
  requestMeetingWithSlotPicker?: (
    id: string,
    phone: string,
    context?: MeetingContext,
  ) => Promise<{ deferred: boolean } | void>;
  setAvatarModalOpened: (v: boolean) => void;
  setSelectedImage: (v: string | null) => void;
  currentUser: any;
  formFields: any[];
  cardFields: string[];
  affinityScores: Record<string, number>;
  highlightEntityId?: string;
  /** Ya se presentaron en el escenario (destacado en vivo): etiqueta "Se presentó" */
  presentedIds?: Set<string>;
}

function InfoRow({
  icon,
  label,
  value,
  highlightText,
}: {
  icon: React.ReactNode;
  label: string;
  value?: string | null;
  highlightText?: string | string[];
}) {
  return (
    <Group gap={8} wrap="nowrap" align="flex-start">
      <ThemeIcon variant="light" radius="xl" size={26}>
        {icon}
      </ThemeIcon>
      <Text size="sm" style={{ minWidth: 0 }}>
        <Text span fw={700}>
          {label}:
        </Text>{" "}
        {value && String(value).trim().length > 0 ? (
          highlightText ? (
            <Highlight highlight={highlightText} component="span" size="sm">
              {value}
            </Highlight>
          ) : (
            value
          )
        ) : (
          "No disponible"
        )}
      </Text>
    </Group>
  );
}

export default function AttendeesView({
  loading = false,
  filteredAssistants,
  showOnlyToday,
  setShowOnlyToday,
  filterByRole,
  setFilterByRole,
  interestOptions,
  interestFilter,
  setInterestFilter,
  eventConfig,
  policies,
  solicitarReunionHabilitado,
  sendMeetingRequest,
  requestMeetingWithSlotPicker,
  setAvatarModalOpened,
  setSelectedImage,
  currentUser,
  formFields,
  cardFields,
  affinityScores,
  highlightEntityId,
  presentedIds,
}: AttendeesViewProps) {
  const theme = useMantineTheme();
  const [searchTerm, setSearchTerm] = useState("");
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [modalOpened, setModalOpened] = useState(false);
  const [selectedAssistant, setSelectedAssistant] = useState<Assistant | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const [vectorResults, setVectorResults] = useState<any[]>([]);
  const [isVectorSearching, setIsVectorSearching] = useState(false);
  const [hasSearchedVector, setHasSearchedVector] = useState(false);
  
  const eventTypeValue = (eventConfig?.eventType || "").toLowerCase();
  const isRuedaNegocios = !eventTypeValue || eventTypeValue === "Rueda de negocios";

  // Efecto para hacer scroll y resaltar la card cuando viene de notificación
  useEffect(() => {
    console.log("eventtype", eventTypeValue, "isRuedaNegocios", isRuedaNegocios);
    if (highlightEntityId) {
      setHighlightedId(highlightEntityId);
      
      // Esperar a que el DOM se renderice
      setTimeout(() => {
        const element = document.getElementById(`assistant-card-${highlightEntityId}`);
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

  const myUid = currentUser?.uid;
  const navigate = useNavigate();
  const { eventId: eventIdFromParams } = useParams<{ eventId: string }>();
  const eventId = currentUser?.eventId || eventIdFromParams;
  const [searchParams, setSearchParams] = useSearchParams();

  // DashboardHeader abre "Editar perfil" con ?editProfile=1 (igual que en Empresas)
  const openEditProfile = () => {
    const next = new URLSearchParams(searchParams);
    next.set("editProfile", "1");
    setSearchParams(next);
  };

  // Búsqueda inteligente (política smartSearchEnabled): índice por asistente con su descripción,
  // empresa, productos y campos, ordenado en el servidor. Sin la política, la búsqueda anterior.
  const smartEnabled = policies?.smartSearchEnabled === true;
  const smart = useSmartSearch(eventId, "attendees", searchTerm, smartEnabled);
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
          body: JSON.stringify({
            text: trimmed,
            category: "assistants",
            eventId: eventId,
            limit: 30,
            threshold: 0.1,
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

  const maxMeetingsText = useMemo(() => {
    const n = eventConfig?.maxMeetingsPerUser;
    if (n === undefined || n === null) return "∞";
    return String(n);
  }, [eventConfig]);

  useEffect(() => {
    console.log("Resultados de búsqueda vectorial (primeros 4):", vectorResults.slice(0, 4));
  }, [vectorResults]);

  useEffect(() => {
    console.log("Resultados de búsqueda vectorial (primeros 4):", vectorResults.slice(0, 4));
  }, [vectorResults]);

  const displayedAssistants = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    
    let baseAssistants = filteredAssistants;
    if (showOnlyToday) {
      baseAssistants = baseAssistants.filter((a) => a.connectedToday === true);
    }
    
    if (filterByRole && isRuedaNegocios) {
      const myRole = normalizeTipoAsistente(currentUser?.data?.tipoAsistente);
      if (myRole === "comprador") {
        baseAssistants = baseAssistants.filter((a) => isVendedor(a.tipoAsistente));
      } else if (myRole === "vendedor") {
        baseAssistants = baseAssistants.filter((a) => isComprador(a.tipoAsistente));
      }
    }
    
    if (!term) {
      // Siempre por afinidad
      return [...baseAssistants].sort(
        (a, b) => (affinityScores[b.id] || 0) - (affinityScores[a.id] || 0),
      );
    }

    if (smartEnabled) {
      // Palabras significativas en cualquier orden, sin tildes; en nombre/empresa pesan más que en
      // otro campo. Orden: afinidad por significado + ese bonus (ver EXACT_BONUS).
      const words = searchWords(searchTerm);
      const scored: any[] = [];
      baseAssistants.forEach((a) => {
        const semantic = smart.scores.get(a.id);
        const nameMatch = containsAllWords(`${a.nombre ?? ""} ${a.empresa ?? ""}`, words);
        const otherMatch =
          !nameMatch &&
          containsAllWords(
            [a.nombre, a.empresa, a.cargo, ...formFields.map((f) => a[f.name])]
              .map((v) => (Array.isArray(v) ? v.join(" ") : typeof v === "object" ? "" : String(v ?? "")))
              .join(" "),
            words,
          );
        let score: number | null = null;
        if (nameMatch || otherMatch) {
          score = (semantic ?? smart.cutoff) + (nameMatch ? EXACT_BONUS.name : EXACT_BONUS.other);
        } else if (semantic !== undefined && semantic >= smart.cutoff) {
          score = semantic;
        }
        if (score === null) return;
        scored.push({ ...a, _score: score, _similarity: semantic, _isSemantic: !nameMatch && !otherMatch });
      });
      return scored.sort((x, y) => y._score - x._score);
    }

    const exactMatches = baseAssistants.filter((a) => {
      return (
        (a.empresa ?? "").toString().toLowerCase().includes(term) ||
        (a.nombre ?? "").toString().toLowerCase().includes(term) ||
        (a.cargo ?? "").toString().toLowerCase().includes(term) ||
        formFields.some((f) =>
          (a[f.name] ?? "").toString().toLowerCase().includes(term)
        )
      );
    });

    let semanticMatches: any[] = [];
    if (vectorResults.length > 0) {
      const exactIds = new Set(exactMatches.map((a) => a.id));
      
      semanticMatches = vectorResults
        .map((v) => {
          const found = baseAssistants.find((a) => a.id === v.id);
          if (found) {
            return {
              ...found,
              _similarity: v.similarity,
              _isSemantic: true,
            };
          }
          return null;
        })
        .filter(Boolean);
        
      semanticMatches = semanticMatches.filter((a) => !exactIds.has(a.id));
    }

    return [...exactMatches, ...semanticMatches];
  }, [filteredAssistants, searchTerm, formFields, showOnlyToday, affinityScores, vectorResults, filterByRole, isRuedaNegocios, currentUser, smartEnabled, smart]);

  // Resumen general (arriba de la lista): solo cuando lo que se ve corresponde a la búsqueda ya
  // resuelta (mientras se escribe la lista mezcla el texto nuevo con los puntajes anteriores)
  const summaryIds = useMemo(
    () =>
      smartEnabled && policies?.smartSearchExplanationsEnabled && !smart.loading && smart.query && smart.query === searchTerm.trim()
        ? displayedAssistants.slice(0, SUMMARY_MAX_RESULTS).map((a: any) => a.id)
        : [],
    [smartEnabled, policies?.smartSearchExplanationsEnabled, smart.loading, smart.query, searchTerm, displayedAssistants],
  );

  // Solo se dibujan las primeras tarjetas; más al hacer scroll (ver useProgressiveList)
  const progressive = useProgressiveList(displayedAssistants, {
    pageSize: 24,
    resetKey: `${searchTerm}|${interestFilter}|${showOnlyToday}|${filterByRole}`,
    getId: (a: any) => a.id,
    revealId: highlightedId,
  });

  const handleOpenModal = async (assistant: Assistant) => {
    // Con "sin aceptación" (requester_picks), se salta el modal de mensaje: se
    // va directo al selector de horario (SlotModal), que ya incluye el
    // mensaje opcional en el mismo paso.
    if (policies?.schedulingMode === "requester_picks" && requestMeetingWithSlotPicker) {
      setLoadingId(assistant.id);
      try {
        await requestMeetingWithSlotPicker(assistant.id, assistant.telefono || "", {});
      } catch {
        showNotification({ title: "Error", message: "No se pudo iniciar la solicitud.", color: "red" });
      } finally {
        setLoadingId(null);
      }
      return;
    }
    setSelectedAssistant(assistant);
    setModalOpened(true);
  };

  const handleConfirmMeeting = async (message: string) => {
    if (!selectedAssistant) return;
    
    setLoadingId(selectedAssistant.id);
    try {
      const send = requestMeetingWithSlotPicker || sendMeetingRequest;
      const result = await send(selectedAssistant.id, selectedAssistant.telefono || "", {
        contextNote: message || undefined,
      });

      if (!(result && (result as any).deferred)) {
        showNotification({
          title: "Solicitud enviada",
          message: `Solicitud enviada a ${selectedAssistant.nombre}${message ? ' con tu mensaje personalizado' : ''}.`,
          color: "teal",
        });
      }

      setModalOpened(false);
      setSelectedAssistant(null);
    } catch {
      showNotification({
        title: "Error",
        message: "No se pudo enviar la solicitud. Intenta de nuevo.",
        color: "red",
      });
    } finally {
      setLoadingId(null);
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
        `}
      </style>
    <Stack gap="md">
      {/* Filtros (estilo app) */}
      <Paper withBorder radius="lg" p="sm">
        <Grid gutter="sm" align="center">
          <Grid.Col span={{ base: 12, sm: 7 }}>
            <TextInput
              placeholder="Buscar por cualquier campo..."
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
                    aria-label="Limpiar búsqueda"
                  >
                    <IconX size={16} />
                  </ActionIcon>
                ) : null
              }
              radius="md"
            />
          </Grid.Col>
          <Grid.Col span={{ base: 12, sm: 5 }}>
            <Select
              data={interestOptions}
              placeholder="Filtrar por interés principal"
              value={interestFilter}
              onChange={setInterestFilter}
              clearable
              searchable
              radius="md"
            />
          </Grid.Col>

          <Grid.Col span={{ base: 12 }}>
            <Group justify="space-between" wrap="wrap">
              <Group gap="xs">
                <Button
                  variant={showOnlyToday ? "filled" : "light"}
                  color={theme.primaryColor}
                  size="xs"
                  leftSection={<IconCalendarCheck size={14} />}
                  onClick={() => setShowOnlyToday((v: boolean) => !v)}
                >
                  {showOnlyToday ? "Solo conectados hoy" : "Todos"}
                </Button>
                {isRuedaNegocios && (
                  <Button
                    variant={filterByRole ? "filled" : "light"}
                    color={theme.primaryColor}
                    size="xs"
                    leftSection={<IconUsers size={14} />}
                    onClick={() => setFilterByRole((v: boolean) => !v)}
                  >
                    {filterByRole ? "Filtrando por contraparte" : "Filtrar por rol"}
                  </Button>
                )}
              </Group>

              <Text size="sm" c="dimmed">
                Máximo:{" "}
                <Text span fw={800}>
                  {maxMeetingsText}
                </Text>{" "}
                {eventConfig?.maxMeetingsPerUser === 1
                  ? "reunión"
                  : "reuniones"}
              </Text>
            </Group>
          </Grid.Col>
        </Grid>
      </Paper>

      {eventId && summaryIds.length > 0 && (
        <SmartSearchSummary eventId={eventId} kind="attendees" query={smart.query} ids={summaryIds} />
      )}

      {/* Alert oportunista */}
      {displayedAssistants.length > 0 && displayedAssistants.length <= 10 && (
        <Alert
          color={theme.primaryColor}
          title="Aún estás entre los primeros"
          styles={{ message: { lineHeight: 1.6 } }}
        >
          Solo hay{" "}
          <strong>
            {displayedAssistants.length} asistente
            {displayedAssistants.length !== 1 ? "s" : ""}
          </strong>{" "}
          registrado{displayedAssistants.length !== 1 ? "s" : ""}. Aprovecha para
          conectar con los pioneros del evento.
        </Alert>
      )}

      {/* Grid */}
      {loading ? (
        <CardGridSkeleton label="Cargando asistentes…" />
      ) : (
      <>
      <Grid gutter="sm">
        {progressive.visible.map((assistant) => {
            const isMine = !!myUid && assistant.id === myUid;
            const disabled =
              !solicitarReunionHabilitado ||
              loadingId === assistant.id ||
              isMine;

            // Verificar si esta card debe ser resaltada (usando el estado temporal)
            const isHighlighted = highlightedId === assistant.id;

            return (
              <Grid.Col
                span={{ base: 12, sm: 6, md: 4, lg: 3 }}
                key={assistant.id}
              >
                <Card
                  id={`assistant-card-${assistant.id}`}
                  withBorder
                  radius="xl"
                  
                  shadow="sm"
                  style={{
                    paddingTop: "25px",
                    paddingRight: "15px",
                    paddingRottom: "15px",
                    paddingLeft: "15px",
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    position: "relative",
                    border: isHighlighted
                      ? "3px solid var(--mantine-color-teal-5)"
                      : isMine
                        ? "2px solid var(--mantine-color-green-5)"
                        : undefined,
                    boxShadow: isHighlighted ? "0 0 20px rgba(20, 184, 166, 0.4)" : undefined,
                    animation: isHighlighted ? "pulse 2s ease-in-out 3" : undefined,
                  }}
                >
                  {/* Tarjeta propia: aviso de que es una vista previa de cómo lo ven los demás */}
                  {isMine && (
                    <Paper
                      radius="md"
                      p="sm"
                      mb="md"
                      mt={isRuedaNegocios && assistant.tipoAsistente ? 12 : 0}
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
                            Así te ven los demás asistentes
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

                  {/* Badge de afinidad */}
                  {!isMine && (
                  <Badge
                      variant="gradient"
                      gradient={{ from: 'teal', to: 'green', deg: 90 }}
                      size="sm"
                      radius="md"
                      leftSection={<IconHeart size={12} />}
                      style={{
                        position: "absolute",
                        top: 10,
                        right: 10,
                        zIndex: 1,
                      }}
                    >
                      {affinityScores[assistant.id] || 0}% afinidad
                    </Badge>
                  )}

                  {/* Badge Búsqueda Inteligente */}
                  {(assistant as any)._isSemantic && (
                    <Badge
                      variant="gradient"
                      gradient={{ from: 'blue', to: 'cyan', deg: 90 }}
                      size="sm"
                      radius="md"
                      leftSection={<IconSparkles size={12} />}
                      style={{
                        position: "absolute",
                        top: 40,
                        right: 10,
                        zIndex: 1,
                      }}
                    >
                      {/* Con la búsqueda inteligente el coseno (~0.6–0.8) no es un porcentaje legible */}
                      {smartEnabled
                        ? "Relacionado"
                        : `${Math.round(((assistant as any)._similarity || 0) * 100)}% Match IA`}
                    </Badge>
                  )}

                  {/* Badge de Rol (Comprador/Vendedor) */}
                  {isRuedaNegocios && assistant.tipoAsistente && (
                    <Badge 
                      size="sm" 
                      variant="light" 
                      radius="md"
                      color={isComprador(assistant.tipoAsistente) ? 'blue' : 'orange'}
                      style={{
                        position: "absolute",
                        top: 10,
                        left: 10,
                        zIndex: 1,
                      }}
                    >
                      {assistant.tipoAsistente}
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
                        top: (isRuedaNegocios && assistant.tipoAsistente) ? 35 : 10,
                        left: 10,
                        zIndex: 2,
                        fontWeight: 700,
                      }}
                    >
                      ¡NUEVO!
                    </Badge>
                  )}

                  {/* Header */}
                  <Group wrap="nowrap" align="center" gap="sm">
                    <Avatar
                      imageProps={{ loading: "lazy" }}
                      src={assistant.photoURL}
                      alt={`Avatar de ${assistant.nombre}`}
                      radius="xl"
                      size={52}
                      style={{ cursor: "pointer" }}
                      onClick={() => {
                        setSelectedImage(assistant.photoURL || null);
                        setAvatarModalOpened(true);
                      }}
                    >
                      {(assistant.nombre || "A")[0]?.toUpperCase()}
                    </Avatar>

                    <Box style={{ minWidth: 0, flex: 1 }}>
                      <Group gap="xs" wrap="nowrap" align="center">
                        <Title order={6} lineClamp={1}>
                          <Highlight highlight={highlightTerm} component="span">
                            {assistant.nombre || "Sin nombre"}
                          </Highlight>
                        </Title>
                        {presentedIds?.has(assistant.id) && (
                          <Badge size="xs" variant="light" color="red" radius="sm" leftSection={<IconMicrophone2 size={10} />} style={{ flexShrink: 0 }}>
                            Se presentó
                          </Badge>
                        )}
                      </Group>
                      <Text size="sm" c="dimmed" lineClamp={1} component="div">
                        <Highlight highlight={highlightTerm} component="span" size="sm">
                          {assistant.cargo || "Asistente"}
                        </Highlight>
                      </Text>
                      <Text
                        size="sm"
                        c="dimmed"
                        component="div"
                        style={{textDecoration: "underline", cursor: assistant.nitNorm !== "sin-nit" && assistant.eventId ? "pointer" : "default"}}
                        onClick={
                          assistant.nitNorm !== "sin-nit" && assistant.eventId
                            ? () =>
                                navigate(
                                  `/dashboard/${assistant.eventId}/company/${assistant.companyId}`,
                                )
                            : undefined
                        }
                      >
                        <Highlight highlight={highlightTerm} component="span" size="sm">
                          {assistant.empresa || "Sin empresa"}
                        </Highlight>
                      </Text>
                    </Box>
                  </Group>

                  {smartEnabled && policies?.smartSearchExplanationsEnabled && (assistant as any)._isSemantic && eventId && (
                    <Box mt="sm">
                      <SmartSearchExplanation
                        eventId={eventId}
                        kind="attendees"
                        id={assistant.id}
                        query={smart.query}
                      />
                    </Box>
                  )}

                  <Divider my="sm" />

                  {/* Body - campos configurables */}
                  <Stack gap={8} style={{ flex: 1, minHeight: 0 }}>
                    {cardFields.map((fieldName) => {
                      const fieldDef = formFields.find(
                        (f: any) => f.name === fieldName,
                      );
                      // Respetar condición showWhen: no mostrar si el asistente no cumple
                      if (fieldDef?.showWhen) {
                        const parentValue = assistant[fieldDef.showWhen.field];
                        const allowed = fieldDef.showWhen.value as string[];
                        if (!parentValue || !allowed.includes(parentValue))
                          return null;
                      }
                      const label = fieldDef
                        ? getFieldLabel(fieldDef, assistant.tipoAsistente)
                        : fieldName;

                      // Campos PDF: mostrar botón de descarga
                      if (fieldDef?.type === "pdf") {
                        const pdfUrl = assistant[fieldName];
                        if (!pdfUrl) return null;
                        return (
                          <Group key={fieldName} gap={8} wrap="nowrap">
                            <ThemeIcon variant="light" radius="xl" size={26} color="red">
                              <IconFileTypePdf size={14} />
                            </ThemeIcon>
                            <Button
                              component="a"
                              href={pdfUrl}
                              target="_blank"
                              rel="noreferrer"
                              variant="light"
                              color="red"
                              size="xs"
                              radius="md"
                              leftSection={<IconFileTypePdf size={13} />}
                            >
                              {label}
                            </Button>
                          </Group>
                        );
                      }

                      const Icon =
                        FIELD_ICONS[fieldName] || IconFileDescription;
                      return (
                        <InfoRow
                          key={fieldName}
                          icon={<Icon size={14} />}
                          label={label}
                          value={formatFieldValue(fieldName, assistant)}
                          highlightText={highlightTerm}
                        />
                      );
                    })}
                  </Stack>

                  {/* CTA */}
                  {isMine ? (
                    <Button
                      mt="md"
                      radius="md"
                      size="sm"
                      fullWidth
                      variant="light"
                      color="green"
                      onClick={openEditProfile}
                    >
                      Editar mi perfil
                    </Button>
                  ) : (
                    <Button
                      mt="md"
                      radius="md"
                      size="sm"
                      fullWidth
                      color={theme.primaryColor}
                      onClick={() => handleOpenModal(assistant)}
                      disabled={disabled}
                      loading={loadingId === assistant.id}
                    >
                      {!solicitarReunionHabilitado
                        ? "Solicitudes deshabilitadas"
                        : "Solicitar reunión"}
                    </Button>
                  )}
                </Card>
              </Grid.Col>
            );
          })}
        {displayedAssistants.length === 0 && (
          <Grid.Col span={12}>
            <Paper withBorder radius="lg" p="lg" style={{ textAlign: "center" }}>
              <Text c="dimmed" mb="md">
                No se encontraron asistentes. Intenta ajustar los filtros de
                búsqueda.
              </Text>
              <Button
                variant="light"
                onClick={() => {
                  setSearchTerm("");
                  setInterestFilter(null);
                  setShowOnlyToday(false);
                }}
              >
                Limpiar filtros
              </Button>
            </Paper>
          </Grid.Col>
        )}
      </Grid>
      <ProgressiveListFooter
        sentinelRef={progressive.sentinelRef}
        hasMore={progressive.hasMore}
        shown={progressive.shown}
        total={progressive.total}
        onMore={progressive.showMore}
        label="asistentes"
      />
      </>
      )}

      {/* Modal de solicitud de reunión */}
      <MeetingRequestModal
        opened={modalOpened}
        recipientName={selectedAssistant?.nombre || ""}
        recipientType="asistente"
        onCancel={() => {
          setModalOpened(false);
          setSelectedAssistant(null);
        }}
        onConfirm={handleConfirmMeeting}
        loading={loadingId === selectedAssistant?.id}
      />
    </Stack>
    </>
  );
}
