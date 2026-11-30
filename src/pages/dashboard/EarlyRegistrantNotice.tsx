// Mensaje en el dashboard para los primeros N registrados (política earlyRegistrantsEnabled).
// functions/registrationNotices.js guarda users/{uid}.earlyRegistrantPosition unos segundos
// después del registro; por eso se escucha el documento en tiempo real (la persona puede
// estar ya en el dashboard). Se muestra una sola vez: al cerrarlo se marca
// earlyRegistrantNoticeSeen.
import { useEffect, useState } from "react";
import { Button, Modal, Stack, Text, ThemeIcon } from "@mantine/core";
import { IconTrophy } from "@tabler/icons-react";
import { doc, onSnapshot, updateDoc } from "firebase/firestore";
import { db } from "../../firebase/firebaseConfig";

export const EARLY_REGISTRANT_DEFAULTS = {
  title: "¡Eres de los primeros en registrarte! 🎉",
  message:
    "¡Hola {nombre}! Eres el registro número {posicion} en {evento}. Gracias por sumarte tan pronto: completa tu perfil y empieza a solicitar tus reuniones antes que nadie.",
};

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));

interface Props {
  uid: string;
  eventName?: string;
  policies?: any;
  primaryColor?: string;
  /** Otro modal obligatorio está abierto (p. ej. la bienvenida): esperar */
  blocked?: boolean;
}

export default function EarlyRegistrantNotice({ uid, eventName, policies, primaryColor, blocked }: Props) {
  const enabled = policies?.earlyRegistrantsEnabled === true;
  const [data, setData] = useState<{ position: number; nombre: string; seen: boolean } | null>(null);
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    if (!enabled || !uid) return;
    return onSnapshot(
      doc(db, "users", uid),
      (snap) => {
        const d = snap.data();
        const position = Number(d?.earlyRegistrantPosition);
        setData(
          position > 0
            ? { position, nombre: String(d?.nombre || "").trim(), seen: d?.earlyRegistrantNoticeSeen === true }
            : null,
        );
      },
      (err) => console.warn("EarlyRegistrantNotice:", err),
    );
  }, [enabled, uid]);

  if (!enabled || !data || data.seen || closed) return null;
  const max = Number(policies?.earlyRegistrantsCount) || 10;
  if (data.position > max) return null;

  const vars = {
    nombre: data.nombre.split(/\s+/)[0] || "",
    evento: eventName || "el evento",
    posicion: String(data.position),
  };
  const title = fill(String(policies?.earlyRegistrantsTitle || "").trim() || EARLY_REGISTRANT_DEFAULTS.title, vars);
  const message = fill(String(policies?.earlyRegistrantsMessage || "").trim() || EARLY_REGISTRANT_DEFAULTS.message, vars);

  const handleClose = () => {
    setClosed(true);
    updateDoc(doc(db, "users", uid), { earlyRegistrantNoticeSeen: true }).catch((err) =>
      console.warn("EarlyRegistrantNotice: no se pudo marcar como visto:", err),
    );
  };

  return (
    <Modal opened={!blocked} onClose={handleClose} centered radius="md" withCloseButton={false}>
      <Stack align="center" gap="md" ta="center" py="sm">
        <ThemeIcon size={64} radius="xl" color={primaryColor || "yellow"} variant="light">
          <IconTrophy size={36} />
        </ThemeIcon>
        <Text fw={700} size="lg">
          {title}
        </Text>
        <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
          {message}
        </Text>
        <Button fullWidth color={primaryColor || undefined} onClick={handleClose}>
          Continuar
        </Button>
      </Stack>
    </Modal>
  );
}
