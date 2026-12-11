// Pie de las listas con renderizado progresivo (ver useProgressiveList): sirve de
// sentinela para cargar más al hacer scroll, y ofrece un botón por si el navegador
// no dispara la carga automática.
import { Button, Loader, Stack, Text } from "@mantine/core";

interface Props {
  sentinelRef: (node: HTMLElement | null) => void;
  hasMore: boolean;
  shown: number;
  total: number;
  onMore: () => void;
  /** Ej. "asistentes", "empresas", "productos" */
  label: string;
}

export default function ProgressiveListFooter({ sentinelRef, hasMore, shown, total, onMore, label }: Props) {
  if (!hasMore) return null;
  return (
    <Stack ref={sentinelRef} align="center" gap={4} py="md">
      <Loader size="sm" type="dots" />
      <Text size="xs" c="dimmed">
        Mostrando {shown} de {total} {label}
      </Text>
      <Button size="xs" variant="subtle" onClick={onMore}>
        Mostrar más
      </Button>
    </Stack>
  );
}
