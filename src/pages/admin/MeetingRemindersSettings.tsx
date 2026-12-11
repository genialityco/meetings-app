import { useEffect, useState } from "react";
import { Alert, Paper, Select, Stack, Switch, Text } from "@mantine/core";
import { analyzeTemplate, fetchWaTemplates, type WaTemplate } from "../../utils/waCampaigns";

/** Subconjunto de EventPolicies que configura el recordatorio antes de cada reunión */
export interface MeetingRemindersConfig {
  meetingRemindersEnabled: boolean;
  meetingRemindersMinutes: number;
  meetingRemindersWhatsapp: boolean;
  meetingRemindersTemplate: { name: string; language: string } | null;
  meetingRemindersEmail: boolean;
}

// Plantilla que usa la Cloud Function cuando no se elige otra (param MEETING_REMINDER_TEMPLATE)
const DEFAULT_TEMPLATE = { name: "notificacion_reunion_networking", language: "es" };
// Su texto dice "comienza en 15 minutos"
const DEFAULT_TEMPLATE_MINUTES = 15;

// El cron corre cada 5 min: menos de 5 minutos saltaría reuniones
const MINUTE_OPTIONS = [5, 10, 15, 20, 30, 45, 60].map((m) => ({ value: String(m), label: `${m} minutos antes` }));

const templateKey = (t: { name: string; language: string }) => `${t.name}|${t.language}`;

interface Props {
  event: any;
  value: MeetingRemindersConfig;
  onChange: (patch: Partial<MeetingRemindersConfig>) => void;
}

export default function MeetingRemindersSettings({ event, value, onChange }: Props) {
  const [templates, setTemplates] = useState<WaTemplate[]>([]);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [loadingTemplates, setLoadingTemplates] = useState(false);

  const showWhatsapp = value.meetingRemindersEnabled && value.meetingRemindersWhatsapp;

  useEffect(() => {
    if (!showWhatsapp || !event?.id || templates.length || loadingTemplates) return;
    setLoadingTemplates(true);
    setTemplatesError(null);
    fetchWaTemplates(event.id)
      .then(setTemplates)
      .catch((e) => setTemplatesError(e.message))
      .finally(() => setLoadingTemplates(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWhatsapp, event?.id]);

  const templateOptions = templates.map((t) => ({ value: templateKey(t), label: `${t.name} (${t.language})` }));
  const onTemplateChange = (v: string | null) => {
    const [name, language] = (v || "").split("|");
    onChange({ meetingRemindersTemplate: v ? { name, language } : null });
  };

  const effectiveTemplate = value.meetingRemindersTemplate || DEFAULT_TEMPLATE;
  const selected = templates.find((t) => templateKey(t) === templateKey(effectiveTemplate));
  const analysis = selected ? analyzeTemplate(selected) : null;
  const bodyText = selected?.components.find((c) => c.type === "BODY")?.text;
  const usesDefault = !value.meetingRemindersTemplate;
  const minutesMismatch = usesDefault && value.meetingRemindersMinutes !== DEFAULT_TEMPLATE_MINUTES;
  const defaultMissing = usesDefault && templates.length > 0 && !selected;

  return (
    <Paper p="md" withBorder radius="md">
      <Text size="xs" fw={700} tt="uppercase" c="dimmed" mb="sm">
        Recordatorio antes de cada reunión
      </Text>
      <Switch
        label="Recordar la reunión a los participantes"
        description="Unos minutos antes de cada reunión aceptada, envía a ambos participantes un aviso con la hora, la mesa, con quién se reúnen y un link directo a su agenda."
        checked={value.meetingRemindersEnabled}
        onChange={(e) => onChange({ meetingRemindersEnabled: e.currentTarget.checked })}
      />

      {value.meetingRemindersEnabled && (
        <Stack gap="sm" mt="md">
          <Select
            label="¿Cuándo enviarlo?"
            data={MINUTE_OPTIONS}
            value={String(value.meetingRemindersMinutes)}
            onChange={(v) => v && onChange({ meetingRemindersMinutes: Number(v) })}
            allowDeselect={false}
            maw={260}
          />
          <Text size="xs" c="dimmed">
            Se revisa cada 5 minutos, así que el aviso puede llegar hasta 5 minutos después del tiempo elegido. Cada
            reunión se avisa una sola vez (otra vez si se cambia de horario). Las reuniones que ya empezaron al
            activarlo no se avisan.
          </Text>

          <Switch
            label="Enviar por WhatsApp"
            checked={value.meetingRemindersWhatsapp}
            onChange={(e) => onChange({ meetingRemindersWhatsapp: e.currentTarget.checked })}
          />
          {value.meetingRemindersWhatsapp && (
            <Stack gap={6} ml="xl">
              <Select
                label="Plantilla de WhatsApp (aprobada en Meta)"
                placeholder={
                  loadingTemplates
                    ? "Cargando plantillas…"
                    : `Predeterminada: ${DEFAULT_TEMPLATE.name} (${DEFAULT_TEMPLATE.language})`
                }
                data={templateOptions}
                value={value.meetingRemindersTemplate ? templateKey(value.meetingRemindersTemplate) : null}
                onChange={onTemplateChange}
                searchable
                clearable
                error={templatesError}
                nothingFoundMessage="Sin plantillas"
              />
              <Text size="xs" c="dimmed">
                Variables del cuerpo, en orden: {"{{1}}"} nombre, {"{{2}}"} evento, {"{{3}}"} fecha, {"{{4}}"} hora,{" "}
                {"{{5}}"} con quién, {"{{6}}"} su empresa, {"{{7}}"} mesa, {"{{8}}"} link a su agenda, {"{{9}}"} minutos
                de anticipación. Si la plantilla usa nombres: nombre, evento, fecha, hora, contraparte,
                empresaContraparte, mesa, link, minutos. Un botón URL dinámico recibe el mismo link.
              </Text>
              {minutesMismatch && (
                <Alert color="orange" p="xs">
                  La plantilla predeterminada dice "comienza en {DEFAULT_TEMPLATE_MINUTES} minutos". Con{" "}
                  {value.meetingRemindersMinutes} minutos elige una plantilla que no tenga el número fijo (o que use la
                  variable de minutos).
                </Alert>
              )}
              {defaultMissing && (
                <Alert color="red" p="xs">
                  La plantilla predeterminada {DEFAULT_TEMPLATE.name} no aparece en la cuenta de WhatsApp. Elige otra.
                </Alert>
              )}
              {bodyText && (
                <Paper p="xs" bg="gray.0" radius="sm">
                  <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
                    {bodyText}
                  </Text>
                </Paper>
              )}
              {analysis &&
                (analysis.unsupported.length > 0 ||
                  analysis.slots.some((s) => s.kind === "header_media" || s.kind === "header_text")) && (
                  <Alert color="orange" p="xs">
                    Esta plantilla tiene elementos que el recordatorio no llena (
                    {[
                      ...analysis.unsupported,
                      ...analysis.slots
                        .filter((s) => s.kind === "header_media" || s.kind === "header_text")
                        .map((s) => s.label),
                    ].join(", ")}
                    ). Usa una plantilla con solo variables en el cuerpo y, opcionalmente, un botón URL.
                  </Alert>
                )}
            </Stack>
          )}

          <Switch
            label="Enviar por correo"
            checked={value.meetingRemindersEmail}
            onChange={(e) => onChange({ meetingRemindersEmail: e.currentTarget.checked })}
          />
        </Stack>
      )}
    </Paper>
  );
}
