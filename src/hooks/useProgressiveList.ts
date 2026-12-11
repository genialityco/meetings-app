// Renderizado progresivo de listas largas (Directorio, Empresas, Productos del dashboard).
//
// Los datos se siguen cargando completos con su suscripción (la búsqueda y los filtros
// trabajan sobre todos los elementos), pero solo se DIBUJAN los primeros `pageSize`;
// al acercarse el usuario al final de la lista (sentinela observado con
// IntersectionObserver) se agregan `pageSize` más. Dibujar cientos de tarjetas de una
// vez era lo que volvía lenta la plataforma.
//
// - `resetKey`: cuando cambia (búsqueda, filtros) se vuelve a mostrar solo la primera página.
// - `revealId` + `getId`: garantiza que ese elemento quede dibujado (p. ej. la tarjeta que
//   una notificación pide resaltar y a la que se hace scroll).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface ProgressiveListOptions<T> {
  pageSize?: number;
  resetKey?: unknown;
  getId?: (item: T) => string;
  revealId?: string | null;
}

export function useProgressiveList<T>(items: T[], options: ProgressiveListOptions<T> = {}) {
  const { pageSize = 24, resetKey, getId, revealId } = options;
  const [count, setCount] = useState(pageSize);

  useEffect(() => {
    setCount(pageSize);
  }, [resetKey, pageSize]);

  useEffect(() => {
    if (!revealId || !getId) return;
    const idx = items.findIndex((it) => getId(it) === revealId);
    if (idx >= 0) setCount((c) => (idx < c ? c : Math.ceil((idx + 1) / pageSize) * pageSize));
    // getId suele ser una función inline: no se incluye para no re-ejecutar en cada render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealId, items, pageSize]);

  const visible = useMemo(() => items.slice(0, count), [items, count]);
  const hasMore = items.length > count;
  const showMore = useCallback(() => setCount((c) => c + pageSize), [pageSize]);

  // Callback ref del sentinela. Depende de `count`: al crecer la lista React vuelve a
  // montar el observer, y si el sentinela sigue cerca de la vista se carga otra página.
  const observerRef = useRef<IntersectionObserver | null>(null);
  const sentinelRef = useCallback(
    (node: HTMLElement | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (!node || typeof IntersectionObserver === "undefined") return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            observer.disconnect();
            setCount((c) => c + pageSize);
          }
        },
        { rootMargin: "0px 0px 800px 0px" },
      );
      observer.observe(node);
      observerRef.current = observer;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pageSize, count],
  );

  useEffect(() => () => observerRef.current?.disconnect(), []);

  return {
    visible,
    hasMore,
    showMore,
    sentinelRef,
    shown: Math.min(count, items.length),
    total: items.length,
  };
}
