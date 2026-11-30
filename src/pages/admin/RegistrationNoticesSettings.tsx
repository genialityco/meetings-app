import { useEffect, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Group,
  NumberInput,
  Paper,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { auth } from "../../firebase/firebaseConfig";
import { EARLY_REGISTRANT_DEFAULTS } from "../dashboard/EarlyRegistrantNotice";
import { fetchWaTemplates, type WaTemplate } from "../../utils/waCampaigns";

/** Subconjunto de EventPolicies de los avisos al registrarse (functions/registrationNotices.js) */
export interface RegistrationNoticesConfig {
  earlyRegistrantsEnabled: boolean;
  earlyRegistrantsCount: number;
  earlyRegistrantsTitle: string;
  earlyRegistrantsMessage: string;
  compatibilityNoticesEnabled: boolean;
  compatibilityThreshold: number;
  compatibilityMaxPerRegistration: number;
  compatibilityMaxPerUser: number;
  compatibilityTemplate: { name: string; language: string } | null;
}

const PREVIEW_URL =
  (import.meta.env.VITE_REGISTRATION_NOTICES_PREVIEW_URL as string) ||
  `https://us-central1-${import.meta.env.VITE_FIREBASE_PROJECT_ID}.cloudfunctions.net/previewRegistrationNotices`;

interface PreviewPerson {
  id: string;
  nombre: string;
  empresa: string;
}
interface PreviewResult {
  registeredViaLanding: number;
  early: { position: number; userId: string; nombre: string; empresa: string; notified: boolean }[];
  profiles: number;
  withoutProfile: number;
  pairs: number;
  aboveThreshold: number;
  histogram: Record<string, number>;
  top: { score: number; a: PreviewPerson; b: PreviewPerson }[];
}

async function runPreview(eventId: string): Promise<PreviewResult> {
  const user = auth.currentUser;
  if (!user) throw new Error("Debes iniciar sesión como administrador");
  const token = await user.getIdToken();
  const res = await fetch(PREVIEW_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ eventId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

const templateKey = (t: { name: string; language: string }) => `${t.name}|${t.language}`;
const parseTemplate = (v: string | null) => {
  if (!v) return null;
  const [name, language] = v.split("|");
  return { name, language };
};

interface Props {
  event: any;
  value: RegistrationNoticesConfig;
  onChange: (patch: Partial<RegistrationNoticesConfig>) => void;
  /** Hay cambios de políticas sin guardar: la simulación lee lo guardado */
  hasUnsavedChanges?: boolean;
  onSaveRequest?: () => Promise<boolean>;
}

export default function RegistrationNoticesSettings({
  event,
  value,
  onChange,
  hasUnsavedChanges = false,
  onSaveRequest,
}: Props) {
  const [templates, setTemplates] = useState<WaTemplate[]>([]);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const anyEnabled = value.earlyRegistrantsEnabled || value.compatibilityNoticesEnabled;

  useEffect(() => {
    if (!value.compatibilityNoticesEnabled || !event?.id || templates.length || loadingTemplates) return;
    setLoadingTemplates(true);
    setTemplatesError(null);
    fetchWaTemplates(event.id)
      .then(setTemplates)
      .catch((e) => setTemplatesError(e.message))
      .finally(() => setLoadingTemplates(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.compatibilityNoticesEnabled, event?.id]);

  const templateOptions = templates.map((t) => ({ value: templateKey(t), label: `${t.name} (${t.language})` }));
  const bodyOf = (t: { name: string; language: string } | null) =>
    t ? templates.find((x) => templateKey(x) === templateKey(t))?.components.find((c) => c.type === "BODY")?.text : undefined;

  const templateSelect = (
    current: { name: string; language: string } | null,
    onSelect: (t: { name: string; language: string } | null) => void,
    help: string,
  ) => {
    const body = bodyOf(current);
    return (
      <Stack gap={6}>
        <Select
          label="Plantilla de WhatsApp (aprobada en Meta)"
          placeholder={loadingTemplates ? "Cargando plantillas…" : "Selecciona una plantilla"}
          data={templateOptions}
          value={current ? templateKey(current) : null}
          onChange={(v) => onSelect(parseTemplate(v))}
          searchable
          clearable
          error={templatesError}
          nothingFoundMessage="Sin plantillas"
        />
        <Text size="xs" c="dimmed">
          {help} Un botón URL dinámico recibe el link de acceso directo (su URL base debe ser la de la app, ej.{" "}
          <code>https://gen-meetings.netlify.app/{"{{1}}"}</code>).
        </Text>
        {body && (
          <Paper p="xs" bg="gray.0" radius="sm">
            <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
              {body}
            </Text>
          </Paper>
        )}
        {!current && (
          <Text size="xs" c="orange.8">
            Sin plantilla no se envía WhatsApp (igual reciben la notificación en el dashboard).
          </Text>
        )}
      </Stack>
    );
  };

  const handlePreview = async () => {
    if (!event?.id) return;
    setRunning(true);
    setPreviewError(null);
    try {
      // La función lee la configuración guardada: guardar primero
      if (hasUnsavedChanges && onSaveRequest && !(await onSaveRequest())) return;
      setPreview(await runPreview(event.id));
    } catch (e: any) {
      setPreviewError(e.message);
    } finally {
      setRunning(false);
    }
  };

  const histogram = preview
    ? Object.entries(preview.histogram)
        .map(([k, n]) => [Number(k), n] as const)
        .sort((a, b) => b[0] - a[0])
    : [];

  return (
    <Paper withBorder radius="md" p="md">
      <Text size="xs" fw={700} tt="uppercase" c="dimmed" mb="sm">
        Avisos al registrarse
      </Text>
      <Stack gap="md">
        <Text size="xs" c="dimmed" mt={-8}>
          Solo para registros hechos por el formulario público del evento (no cargas desde el admin ni
          compañeros registrados desde Mi empresa). Cada registro se procesa una sola vez.
        </Text>

        <Switch
          label="Mensaje a los primeros registrados"
          description="Quienes estén entre los primeros N registros del formulario ven un mensaje en su dashboard (una sola vez, al entrar)."
          checked={value.earlyRegistrantsEnabled}
          onChange={(e) => onChange({ earlyRegistrantsEnabled: e.currentTarget.checked })}
        />
        {value.earlyRegistrantsEnabled && (
          <Stack gap="sm" pl="xl">
            <NumberInput
              label="Cantidad de primeros registrados"
              min={1}
              max={10000}
              value={value.earlyRegistrantsCount}
              onChange={(v) => onChange({ earlyRegistrantsCount: Number(v) || 1 })}
              style={{ maxWidth: 220 }}
            />
            <TextInput
              label="Título del mensaje"
              placeholder={EARLY_REGISTRANT_DEFAULTS.title}
              value={value.earlyRegistrantsTitle}
              onChange={(e) => onChange({ earlyRegistrantsTitle: e.currentTarget.value })}
            />
            <Textarea
              label="Texto del mensaje"
              placeholder={EARLY_REGISTRANT_DEFAULTS.message}
              autosize
              minRows={3}
              value={value.earlyRegistrantsMessage}
              onChange={(e) => onChange({ earlyRegistrantsMessage: e.currentTarget.value })}
            />
            <Text size="xs" c="dimmed">
              Variables: {"{nombre}"}, {"{evento}"}, {"{posicion}"} (su puesto de registro). Si lo dejas vacío se usa
              el texto de ejemplo.
            </Text>
          </Stack>
        )}

        <Switch
          label="Avisar a contactos compatibles"
          description="Al registrarse alguien, se compara su perfil (empresa, cargo, descripción y respuestas del formulario) con el de los demás asistentes. Si la compatibilidad supera el umbral, ambos reciben un WhatsApp con el porqué."
          checked={value.compatibilityNoticesEnabled}
          onChange={(e) => onChange({ compatibilityNoticesEnabled: e.currentTarget.checked })}
        />
        {value.compatibilityNoticesEnabled && (
          <Stack gap="sm" pl="xl">
            <SimpleGrid cols={{ base: 1, sm: 3 }}>
              <NumberInput
                label="Umbral de compatibilidad"
                description="0 a 100. Usa la simulación para calibrarlo."
                min={0}
                max={100}
                value={value.compatibilityThreshold}
                onChange={(v) => onChange({ compatibilityThreshold: Number(v) || 0 })}
              />
              <NumberInput
                label="Máx. parejas por registro"
                description="Las más compatibles primero"
                min={1}
                max={50}
                value={value.compatibilityMaxPerRegistration}
                onChange={(v) => onChange({ compatibilityMaxPerRegistration: Number(v) || 1 })}
              />
              <NumberInput
                label="Máx. avisos por persona"
                description="En todo el evento"
                min={1}
                max={500}
                value={value.compatibilityMaxPerUser}
                onChange={(v) => onChange({ compatibilityMaxPerUser: Number(v) || 1 })}
              />
            </SimpleGrid>
            {templateSelect(
              value.compatibilityTemplate,
              (t) => onChange({ compatibilityTemplate: t }),
              "Variables del cuerpo, en orden: {{1}} nombre, {{2}} evento, {{3}} contraparte, {{4}} empresa de la contraparte, {{5}} resumen del porqué, {{6}} link de acceso. Con nombres: nombre, evento, contraparte, empresaContraparte, resumen, link.",
            )}
          </Stack>
        )}

        {anyEnabled && (
          <Stack gap="xs">
            <Group>
              <Button size="xs" variant="light" loading={running} onClick={handlePreview}>
                Simular (no envía nada)
              </Button>
              {hasUnsavedChanges && (
                <Text size="xs" c="dimmed">
                  Se guardarán las políticas antes de simular.
                </Text>
              )}
            </Group>
            {previewError && (
              <Alert color="red" p="xs">
                {previewError}
              </Alert>
            )}
            {preview && (
              <Stack gap="sm">
                <Group gap="xs">
                  <Badge variant="light">{preview.registeredViaLanding} registros por formulario</Badge>
                  <Badge variant="light">{preview.pairs} parejas posibles</Badge>
                  <Badge variant="light" color="teal">
                    {preview.aboveThreshold} sobre el umbral ({value.compatibilityThreshold})
                  </Badge>
                  {preview.withoutProfile > 0 && (
                    <Badge variant="light" color="gray">
                      {preview.withoutProfile} sin datos de perfil
                    </Badge>
                  )}
                </Group>

                {value.earlyRegistrantsEnabled && (
                  <div>
                    <Text size="sm" fw={600} mb={4}>
                      Primeros registrados{" "}
                      <Text span size="xs" c="dimmed" fw={400}>
                        (✓ = ya vio el mensaje)
                      </Text>
                    </Text>
                    {preview.early.length === 0 ? (
                      <Text size="xs" c="dimmed">
                        Aún no hay registros por el formulario.
                      </Text>
                    ) : (
                      <Text size="xs">
                        {preview.early
                          .map((e) => `${e.position}. ${e.nombre}${e.empresa ? ` (${e.empresa})` : ""}${e.notified ? " ✓" : ""}`)
                          .join(" · ")}
                      </Text>
                    )}
                  </div>
                )}

                {histogram.length > 0 && (
                  <div>
                    <Text size="sm" fw={600} mb={4}>
                      Distribución de puntajes
                    </Text>
                    <Group gap={6}>
                      {histogram.map(([bucket, n]) => (
                        <Badge
                          key={bucket}
                          variant={bucket >= value.compatibilityThreshold ? "filled" : "light"}
                          color={bucket >= value.compatibilityThreshold ? "teal" : "gray"}
                        >
                          {bucket}-{bucket + 4}: {n}
                        </Badge>
                      ))}
                    </Group>
                  </div>
                )}

                {preview.top.length > 0 && (
                  <ScrollArea.Autosize mah={280}>
                    <Table striped fz="xs">
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>Puntaje</Table.Th>
                          <Table.Th>Persona A</Table.Th>
                          <Table.Th>Persona B</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {preview.top.map((p) => (
                          <Table.Tr key={`${p.a.id}_${p.b.id}`}>
                            <Table.Td>
                              <Badge size="sm" color={p.score >= value.compatibilityThreshold ? "teal" : "gray"}>
                                {p.score}
                              </Badge>
                            </Table.Td>
                            <Table.Td>
                              {p.a.nombre}
                              {p.a.empresa ? ` · ${p.a.empresa}` : ""}
                            </Table.Td>
                            <Table.Td>
                              {p.b.nombre}
                              {p.b.empresa ? ` · ${p.b.empresa}` : ""}
                            </Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  </ScrollArea.Autosize>
                )}
              </Stack>
            )}
          </Stack>
        )}
      </Stack>
    </Paper>
  );
}
