// Editor visual de la estructura de la agenda: alargar/acortar la jornada de cada día
// (agregar o quitar horarios al inicio o al final) y añadir/quitar mesas.
//
// Los cambios se acumulan como "pendientes" y se previsualizan sobre la grilla
// (horario × mesa) antes de guardarlos. Al guardar se recalcula el plan con datos frescos
// de Firestore y solo se aplica si ningún slot a eliminar tiene una reunión activa.
//
// Reglas:
// - Los horarios nuevos siguen la grilla existente del día (duración + pausa del evento).
// - Las mesas nuevas se crean en TODOS los días con los mismos horarios de las demás;
//   si en ese horario todas las mesas están bloqueadas como descanso (o cae en un bloque
//   de descanso del día), el slot nuevo también se crea como descanso.
// - Solo se pueden quitar las últimas mesas (la matriz indexa por número de mesa).
// - Las reuniones de slots que se quitan se reasignan (si está activado) al slot libre más
//   cercano del mismo día: primero en la misma mesa, si no en otra (no en modo mesa fija),
//   sin chocar con otras reuniones ni horarios bloqueados de los participantes. Si alguna no
//   tiene dónde ir, el cambio queda bloqueado hasta liberarla.
// - Además de los slots se actualiza config.numTables / config.tableNames y
//   config.dailyConfig[fecha].startTime/endTime, para que la configuración coincida.
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Group,
  List,
  Loader,
  Modal,
  ScrollArea,
  Select,
  SimpleGrid,
  Switch,
  Stack,
  Text,
  Title,
  Tooltip,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconClockHour4,
  IconCopy,
  IconDeviceFloppy,
  IconMinus,
  IconPlus,
  IconTable,
} from "@tabler/icons-react";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { db } from "../../firebase/firebaseConfig";

// ---------------------------------------------------------------- tipos y helpers

type Slot = {
  id: string;
  date?: string;
  tableNumber: number;
  startTime: string;
  endTime: string;
  available?: boolean;
  meetingId?: string | null;
  isBreak?: boolean;
};
type NewSlot = Omit<Slot, "id">;
type Row = { start: number; end: number; slots: Slot[] };
type Range = { start: number; end: number };
type DayModel = {
  day: string;
  rows: Row[];
  startOpts: number[];
  endOpts: number[];
  defaultRange: Range;
  block: number;
  dur: number;
};
type MeetingDoc = {
  id: string;
  status?: string;
  slotId?: string | null;
  participants?: string[];
  requesterId?: string;
  receiverId?: string;
  timeSlot?: string;
  meetingDate?: string;
  tableAssigned?: string;
  lockIds?: string[];
  isExternal?: boolean;
};
type Busy = { meetingId: string; start: number; end: number };
type MeetingIndex = {
  fallbackDay: string;
  byId: Map<string, MeetingDoc>;
  activeBySlot: Map<string, MeetingDoc[]>;
  /** `${uid}|${fecha}` -> horarios ocupados por reuniones aceptadas de esa persona */
  busy: Map<string, Busy[]>;
  /** `${fecha}_${inicioMin}_${mesa}` ocupados por reuniones aceptadas (aunque el slot no lo diga) */
  taken: Map<string, string>;
};
/** Slot libre al que se puede mover una reunión (existente o que se va a crear) */
type Candidate = {
  key: string;
  slotId?: string;
  day: string;
  start: number;
  end: number;
  table: number;
  startTime: string;
  endTime: string;
};
type Move = { meeting: MeetingDoc; participants: string[]; from: Slot; to: Candidate };
type ReassignOptions = {
  enabled: boolean;
  /** tableMode "fixed": la mesa pertenece a la empresa, no se cambia de mesa */
  sameTableOnly: boolean;
  nowMs: number;
  /** uid -> `${fecha}|${HH:MM}` que la persona bloqueó en su agenda */
  blocked: Map<string, Set<string>>;
  /** Si una reunión no tiene a dónde ir, conservar su slot (no borrarlo) en vez de bloquear el guardado */
  keepUnresolved: boolean;
};
type PlanDay = { day: string; from: Range; to: Range; addedRows: number; removedRows: number; rowsAfter: number };
type Plan = {
  creates: NewSlot[];
  deletes: Slot[];
  /** Slots con reunión activa que no se pudieron reasignar: impiden guardar */
  blockers: Slot[];
  /** Igual que blockers, pero con keepUnresolved: el slot se conserva y no impide guardar */
  kept: Slot[];
  keptIds: Set<string>;
  /** slotId -> por qué no se pudo reasignar su reunión */
  reasons: Map<string, string>;
  moves: Move[];
  days: PlanDay[];
  emptyDays: string[];
  addKeys: Record<string, Map<string, "free" | "break">>;
  deleteIds: Set<string>;
  blockerIds: Set<string>;
  moveFromIds: Map<string, Move>;
  /** `${fecha}_${inicioMin}_${mesa}` -> reunión que llega a ese slot */
  moveToKeys: Map<string, Move>;
};

const DAY_END = 24 * 60;
const INACTIVE_STATUSES = new Set(["cancelled", "rejected"]);
const BATCH_SIZE = 450;

const toMin = (t?: string) => {
  const [h, m] = String(t || "").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};
const toTime = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

const formatDay = (d: string) => {
  if (!d) return "Sin fecha";
  const date = new Date(`${d}T00:00:00`);
  if (Number.isNaN(date.getTime())) return d;
  return date.toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short" });
};

const sameRange = (a: Range, b: Range) => a.start === b.start && a.end === b.end;

function getEventDates(config: any): string[] {
  if (Array.isArray(config?.eventDates) && config.eventDates.length) return config.eventDates;
  return config?.eventDate ? [config.eventDate] : [];
}

const isActiveMeeting = (m?: MeetingDoc): m is MeetingDoc => !!m && !INACTIVE_STATUSES.has(m.status || "");

const parseTimeSlot = (ts?: string): Range | null => {
  const [s, e] = String(ts || "").split(" - ");
  if (!s || !e) return null;
  return { start: toMin(s.trim()), end: toMin(e.trim()) };
};

const meetingParticipants = (m: MeetingDoc) =>
  [...new Set([...(m.participants || []), m.requesterId, m.receiverId].filter(Boolean) as string[])];

const toMeetingDoc = (id: string, d: any): MeetingDoc => ({
  id,
  status: d.status,
  slotId: d.slotId || null,
  participants: Array.isArray(d.participants) ? d.participants : undefined,
  requesterId: d.requesterId,
  receiverId: d.receiverId,
  timeSlot: d.timeSlot,
  meetingDate: d.meetingDate,
  tableAssigned: d.tableAssigned,
  lockIds: Array.isArray(d.lockIds) ? d.lockIds : undefined,
  isExternal: !!d.isExternal,
});

const numericTable = (t?: string) => (/^\d+$/.test(String(t ?? "").trim()) ? Number(t) : null);

function indexMeetings(meetings: MeetingDoc[], fallbackDay: string): MeetingIndex {
  const byId = new Map<string, MeetingDoc>();
  const activeBySlot = new Map<string, MeetingDoc[]>();
  const busy = new Map<string, Busy[]>();
  const taken = new Map<string, string>();
  meetings.forEach((m) => {
    byId.set(m.id, m);
    if (!isActiveMeeting(m)) return;
    if (m.slotId) activeBySlot.set(m.slotId, [...(activeBySlot.get(m.slotId) || []), m]);
    // Ocupan a la persona las aceptadas (también las libres/externas, que no tienen slot)
    if (m.status !== "accepted" && m.status !== "standby") return;
    const r = parseTimeSlot(m.timeSlot);
    if (!r) return;
    const day = m.meetingDate || fallbackDay;
    meetingParticipants(m).forEach((uid) => {
      const k = `${uid}|${day}`;
      const arr = busy.get(k) || [];
      arr.push({ meetingId: m.id, ...r });
      busy.set(k, arr);
    });
    const table = numericTable(m.tableAssigned);
    if (!m.isExternal && table !== null) taken.set(`${day}_${r.start}_${table}`, m.id);
  });
  return { fallbackDay, byId, activeBySlot, busy, taken };
}

// ¿La reunión está realmente en este slot? (misma hora, fecha y —si se sabe— mesa).
// Evita tratar como "reunión del slot" referencias viejas de reuniones que ya se movieron.
function meetingSitsIn(m: MeetingDoc, slot: Slot, fallbackDay: string) {
  const r = parseTimeSlot(m.timeSlot);
  if (!r) return true; // sin hora registrada: se confía en la referencia
  if (r.start !== toMin(slot.startTime)) return false;
  const day = slot.date || fallbackDay;
  if (m.meetingDate && day && m.meetingDate !== day) return false;
  const table = numericTable(m.tableAssigned);
  if (table !== null && table !== Number(slot.tableNumber)) return false;
  return true;
}

function activeMeetingFor(slot: Slot, idx: MeetingIndex): MeetingDoc | undefined {
  const bySlotMeetingId = slot.meetingId ? idx.byId.get(slot.meetingId) : undefined;
  if (isActiveMeeting(bySlotMeetingId) && meetingSitsIn(bySlotMeetingId, slot, idx.fallbackDay)) return bySlotMeetingId;
  return (idx.activeBySlot.get(slot.id) || []).find((m) => meetingSitsIn(m, slot, idx.fallbackDay));
}


const dayStartMs = (day: string) => {
  const t = new Date(`${day}T00:00:00`).getTime();
  return Number.isNaN(t) ? null : t;
};

// Agrupa los slots por día y por hora de inicio, y calcula las horas de inicio/fin
// alcanzables siguiendo la grilla del día.
function buildDayModels(slots: Slot[], dates: string[], config: any): Record<string, DayModel> {
  const fallbackDay = dates[0] || "";
  const byDay: Record<string, Slot[]> = {};
  dates.forEach((d) => (byDay[d] = []));
  slots.forEach((s) => {
    const d = s.date || fallbackDay;
    (byDay[d] ||= []).push(s);
  });

  const models: Record<string, DayModel> = {};
  for (const [day, list] of Object.entries(byDay)) {
    const map = new Map<number, Row>();
    list.forEach((s) => {
      if (!s.startTime) return;
      const st = toMin(s.startTime);
      let row = map.get(st);
      if (!row) {
        row = { start: st, end: s.endTime ? toMin(s.endTime) : st, slots: [] };
        map.set(st, row);
      }
      row.slots.push(s);
    });
    const rows = [...map.values()].sort((a, b) => a.start - b.start);

    const cfgDur = Number(config?.meetingDuration);
    const rowDur = rows[0] ? rows[0].end - rows[0].start : 0;
    const dur = cfgDur > 0 ? cfgDur : rowDur > 0 ? rowDur : 15;
    const block = dur + Math.max(0, Number(config?.breakTime) || 0);

    let startOpts: number[] = [];
    let endOpts: number[] = [];
    let defaultRange: Range = { start: 0, end: 0 };
    if (rows.length) {
      const first = rows[0].start;
      const last = rows[rows.length - 1].start;
      const starts = new Set(rows.map((r) => r.start));
      for (let t = first - block; t >= 0; t -= block) starts.add(t);
      const ends = new Set(rows.map((r) => r.end));
      for (let t = last + block; t + dur <= DAY_END; t += block) ends.add(t + dur);
      startOpts = [...starts].sort((a, b) => a - b);
      endOpts = [...ends].sort((a, b) => a - b);
      defaultRange = { start: first, end: Math.max(...rows.map((r) => r.end)) };
    }
    models[day] = { day, rows, startOpts, endOpts, defaultRange, block, dur };
  }
  return models;
}

// Qué horarios del día se conservan, se quitan o se agregan para un rango dado.
function resolveDay(m: DayModel, r: Range) {
  const kept: Row[] = [];
  const removed: Row[] = [];
  m.rows.forEach((row) => (row.start >= r.start && row.end <= r.end ? kept : removed).push(row));
  const added: Range[] = [];
  if (m.rows.length) {
    const first = m.rows[0].start;
    const last = m.rows[m.rows.length - 1].start;
    for (let t = first - m.block; t >= r.start; t -= m.block) {
      if (t + m.dur <= r.end) added.push({ start: t, end: t + m.dur });
    }
    for (let t = last + m.block; t + m.dur <= r.end; t += m.block) {
      if (t >= r.start) added.push({ start: t, end: t + m.dur });
    }
  }
  return { kept, removed, added };
}

function dayBreakBlocks(config: any, day: string): Range[] {
  const raw = config?.dailyConfig?.[day]?.breakBlocks ?? config?.breakBlocks ?? [];
  return (Array.isArray(raw) ? raw : [])
    .filter((b: any) => b?.start && b?.end)
    .map((b: any) => ({ start: toMin(b.start), end: toMin(b.end) }));
}

function computePlan(params: {
  models: Record<string, DayModel>;
  ranges: Record<string, Range>;
  currentTables: number;
  targetTables: number;
  meetings: MeetingIndex;
  config: any;
  fallbackDay: string;
  reassign: ReassignOptions;
}): Plan {
  const { models, ranges, currentTables, targetTables, meetings, config, fallbackDay, reassign } = params;
  const plan: Plan = {
    creates: [],
    deletes: [],
    blockers: [],
    kept: [],
    keptIds: new Set(),
    reasons: new Map(),
    moves: [],
    days: [],
    emptyDays: [],
    addKeys: {},
    deleteIds: new Set(),
    blockerIds: new Set(),
    moveFromIds: new Map(),
    moveToKeys: new Map(),
  };
  const newCandidates: Candidate[] = [];
  const markDelete = (s: Slot) => {
    if (plan.deleteIds.has(s.id)) return;
    plan.deleteIds.add(s.id);
    plan.deletes.push(s);
  };

  for (const m of Object.values(models)) {
    if (!m.rows.length) continue;
    const day = m.day;
    const range = ranges[day] ?? m.defaultRange;
    const { kept, removed, added } = resolveDay(m, range);
    const breaks = dayBreakBlocks(config, day);
    const inBreak = (s: number, e: number) => breaks.some((b) => s < b.end && e > b.start);
    const keys = (plan.addKeys[day] = new Map());
    const pushCreate = (start: number, end: number, table: number, isBreak: boolean) => {
      const slot: NewSlot = { tableNumber: table, startTime: toTime(start), endTime: toTime(end), available: !isBreak };
      if (day) slot.date = day;
      if (isBreak) {
        slot.isBreak = true;
        slot.meetingId = null;
      }
      plan.creates.push(slot);
      keys.set(`${start}_${table}`, isBreak ? "break" : "free");
      if (!isBreak) {
        newCandidates.push({
          key: `${day}_${start}_${table}`,
          day,
          start,
          end,
          table,
          startTime: slot.startTime,
          endTime: slot.endTime,
        });
      }
    };

    // Horarios que salen de la jornada: se borran en todas las mesas
    removed.forEach((row) => row.slots.forEach(markDelete));

    // Mesas que se quitan (solo las últimas): se borran en los horarios que quedan
    if (targetTables < currentTables) {
      kept.forEach((row) =>
        row.slots.forEach((s) => {
          const t = Number(s.tableNumber);
          if (t > targetTables && t <= currentTables) markDelete(s);
        }),
      );
    }

    // Horarios nuevos: un slot por mesa
    added.forEach((r) => {
      const isBreak = inBreak(r.start, r.end);
      for (let t = 1; t <= targetTables; t++) pushCreate(r.start, r.end, t, isBreak);
    });

    // Mesas nuevas: copian los horarios que se conservan (y su estado de descanso)
    if (targetTables > currentTables) {
      kept.forEach((row) => {
        const base = row.slots.filter((s) => Number(s.tableNumber) <= currentTables);
        const allBreak = base.length > 0 && base.every((s) => s.isBreak);
        const isBreak = allBreak || inBreak(row.start, row.end);
        for (let t = currentTables + 1; t <= targetTables; t++) {
          if (row.slots.some((s) => Number(s.tableNumber) === t)) continue;
          pushCreate(row.start, row.end, t, isBreak);
        }
      });
    }

    const rowsAfter = kept.length + added.length;
    if (!rowsAfter) plan.emptyDays.push(day);
    if (!sameRange(range, m.defaultRange)) {
      plan.days.push({
        day,
        from: m.defaultRange,
        to: range,
        addedRows: added.length,
        removedRows: removed.length,
        rowsAfter,
      });
    }
  }

  // ---- Reuniones en slots que se quitan: se reasignan al slot libre más cercano del
  // mismo día (primero en la misma mesa, si no en otra), sin chocar con otras reuniones
  // de los participantes. Las que no tienen dónde ir quedan como bloqueo.
  const pool: Record<string, Candidate[]> = {};
  for (const m of Object.values(models)) {
    for (const row of m.rows) {
      for (const s of row.slots) {
        const table = Number(s.tableNumber);
        if (plan.deleteIds.has(s.id) || table > targetTables) continue;
        if (s.isBreak || s.available !== true || s.meetingId || activeMeetingFor(s, meetings)) continue;
        if (meetings.taken.has(`${m.day}_${row.start}_${table}`)) continue; // una reunión está ahí aunque el slot no lo marque
        (pool[m.day] ||= []).push({
          key: `${m.day}_${row.start}_${table}`,
          slotId: s.id,
          day: m.day,
          start: row.start,
          end: s.endTime ? toMin(s.endTime) : row.end,
          table,
          startTime: s.startTime,
          endTime: s.endTime,
        });
      }
    }
  }
  newCandidates.forEach((c) => {
    if (!meetings.taken.has(c.key)) (pool[c.day] ||= []).push(c);
  });

  const affected: { slot: Slot; meeting: MeetingDoc; day: string }[] = [];
  const seenMeetings = new Set<string>();
  plan.deletes.forEach((slot) => {
    const meeting = activeMeetingFor(slot, meetings);
    if (!meeting || seenMeetings.has(meeting.id)) return;
    seenMeetings.add(meeting.id);
    affected.push({ slot, meeting, day: slot.date || fallbackDay });
  });
  affected.sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      toMin(a.slot.startTime) - toMin(b.slot.startTime) ||
      Number(a.slot.tableNumber) - Number(b.slot.tableNumber),
  );

  const busy = new Map<string, Busy[]>();
  meetings.busy.forEach((v, k) => busy.set(k, [...v]));
  const claimed = new Set<string>();

  for (const { slot, meeting, day } of affected) {
    const block = (reason: string) => {
      plan.reasons.set(slot.id, reason);
      if (reassign.keepUnresolved) {
        // Se conserva el slot con su reunión: deja de estar entre los que se borran
        plan.deleteIds.delete(slot.id);
        plan.deletes = plan.deletes.filter((s) => s.id !== slot.id);
        plan.kept.push(slot);
        plan.keptIds.add(slot.id);
      } else {
        plan.blockers.push(slot);
        plan.blockerIds.add(slot.id);
      }
    };
    if (!reassign.enabled) {
      block("la reasignación automática está desactivada");
      continue;
    }
    const participants = meetingParticipants(meeting);
    const orig = toMin(slot.startTime);
    const table = Number(slot.tableNumber);
    const breaks = dayBreakBlocks(config, day);
    const base = dayStartMs(day);
    // Solo se descartan horarios pasados si la reunión todavía no ha ocurrido (si el día
    // ya pasó, p. ej. un ajuste posterior al evento, cualquier horario sirve)
    const meetingIsUpcoming = base === null || base + orig * 60000 > reassign.nowMs;

    const sameTable = (c: Candidate) => !reassign.sameTableOnly || c.table === table;
    const notClaimed = (c: Candidate) => !claimed.has(c.key);
    const notBreak = (c: Candidate) => !breaks.some((b) => c.start < b.end && c.end > b.start);
    const notPast = (c: Candidate) => !meetingIsUpcoming || base === null || base + c.start * 60000 > reassign.nowMs;
    const participantsFree = (c: Candidate) =>
      participants.every((uid) => {
        if (reassign.blocked.get(uid)?.has(`${day}|${c.startTime}`)) return false;
        const list = busy.get(`${uid}|${day}`) || [];
        return !list.some((b) => b.meetingId !== meeting.id && c.start < b.end && c.end > b.start);
      });
    const byDistance = (a: Candidate, b: Candidate) =>
      Math.abs(a.start - orig) - Math.abs(b.start - orig) ||
      a.start - b.start ||
      Math.abs(a.table - table) - Math.abs(b.table - table);

    // Filtros en cascada para poder explicar por qué no hay destino
    const s0 = (pool[day] || []).filter(sameTable);
    const s1 = s0.filter(notClaimed);
    const s2 = s1.filter(notBreak);
    const s3 = s2.filter(notPast);
    const candidates = s3.filter(participantsFree);

    let pick = candidates.filter((c) => c.table === table).sort(byDistance)[0];
    if (!pick) pick = candidates.filter((c) => c.table !== table).sort(byDistance)[0];
    if (!pick) {
      const where = reassign.sameTableOnly ? "en su mesa (el evento usa mesa fija)" : "ese día";
      block(
        !s0.length
          ? `no quedan slots libres ${where}`
          : !s1.length
            ? `los slots libres ${where} ya se usaron para otras reuniones reasignadas`
            : !s2.length
              ? `los slots libres ${where} caen en horario de descanso`
              : !s3.length
                ? `los slots libres ${where} ya pasaron`
                : `en los ${s3.length} slot(s) libres ${where} alguno de los participantes ya tiene otra reunión o bloqueó ese horario`,
      );
      continue;
    }

    const chosen = pick;
    claimed.add(chosen.key);
    participants.forEach((uid) => {
      const k = `${uid}|${day}`;
      const list = (busy.get(k) || []).filter((b) => b.meetingId !== meeting.id);
      list.push({ meetingId: meeting.id, start: chosen.start, end: chosen.end });
      busy.set(k, list);
    });
    const move: Move = { meeting, participants, from: slot, to: chosen };
    plan.moves.push(move);
    plan.moveFromIds.set(slot.id, move);
    plan.moveToKeys.set(chosen.key, move);
  }
  // Slots conservados con keepUnresolved: un día puede quedar "vacío" de horarios
  // nuevos pero conservar esos slots, así que no se considera vacío.
  if (plan.kept.length) {
    const daysWithKept = new Set(plan.kept.map((s) => s.date || fallbackDay));
    plan.emptyDays = plan.emptyDays.filter((d) => !daysWithKept.has(d));
  }
  return plan;
}

// Mueve una reunión a su nuevo slot en una transacción: verifica que la reunión siga
// activa, que el destino siga libre y que ningún participante tenga ya un lock en ese
// horario; reemplaza los locks, ocupa el destino y borra el slot de origen.
async function moveMeetingTx(eventId: string, move: Move, targetSlotId: string) {
  const { meeting, from, to } = move;
  const day = to.day;
  const meetingRef = doc(db, "events", eventId, "meetings", meeting.id);
  const fromRef = doc(db, "events", eventId, "agenda", from.id);
  const toRef = doc(db, "events", eventId, "agenda", targetSlotId);

  // Usuarios con lock: participantes + los que ya tenía la reunión (p. ej. compañeros de grupo)
  const oldDay = String(meeting.meetingDate || day).replace(/-/g, "");
  const prefix = `${eventId}_`;
  const lockUsers = new Set(move.participants);
  (meeting.lockIds || []).forEach((id) => {
    if (!id.startsWith(prefix)) return;
    const rest = id.slice(prefix.length);
    const i = rest.lastIndexOf(`_${oldDay}_`);
    if (i > 0) lockUsers.add(rest.slice(0, i));
  });
  const users = [...lockUsers];
  const dayNo = day.replace(/-/g, "");
  const newLockIds = day ? users.map((uid) => `${eventId}_${uid}_${dayNo}_${to.startTime}-${to.endTime}`) : [];

  await runTransaction(db, async (tx) => {
    const [mSnap, fSnap, tSnap] = await Promise.all([tx.get(meetingRef), tx.get(fromRef), tx.get(toRef)]);
    const lockSnaps = await Promise.all(newLockIds.map((id) => tx.get(doc(db, "locks", id))));

    if (!mSnap.exists()) throw new Error("la reunión ya no existe");
    const m = mSnap.data() as any;
    if (INACTIVE_STATUSES.has(m.status || "")) throw new Error("la reunión ya no está activa");
    const t = tSnap.exists() ? (tSnap.data() as any) : null;
    if (!t || t.available !== true || t.meetingId || t.isBreak) throw new Error("el horario destino ya no está libre");
    if (lockSnaps.some((s) => s.exists() && (s.data() as any).meetingId !== meeting.id)) {
      throw new Error("un participante ya tiene otra reunión a esa hora");
    }

    const oldLockIds: string[] = m.lockIds || [];
    oldLockIds.filter((id) => !newLockIds.includes(id)).forEach((id) => tx.delete(doc(db, "locks", id)));
    newLockIds.forEach((id, i) =>
      tx.set(doc(db, "locks", id), {
        eventId,
        userId: users[i],
        meetingId: meeting.id,
        date: day,
        start: to.startTime,
        end: to.endTime,
        createdAt: new Date(),
      }),
    );
    tx.update(meetingRef, {
      timeSlot: `${to.startTime} - ${to.endTime}`,
      tableAssigned: String(to.table),
      meetingDate: m.meetingDate || day || null,
      startMinutes: to.start,
      endMinutes: to.end,
      slotId: targetSlotId,
      lockIds: newLockIds,
      updatedAt: new Date(),
      rescheduledFrom: {
        timeSlot: m.timeSlot || null,
        tableAssigned: m.tableAssigned || null,
        slotId: from.id,
        reason: "ajuste_agenda",
        at: new Date(),
      },
    });
    tx.update(toRef, { available: false, meetingId: meeting.id });
    if (fSnap.exists()) tx.delete(fromRef);
  });
}

// Elige la opción más cercana a un valor (para "aplicar a todos los días")
const closest = (opts: number[], v: number) =>
  opts.reduce((best, o) => (Math.abs(o - v) < Math.abs(best - v) ? o : best), opts[0]);

// ---------------------------------------------------------------- estilos de celdas

type CellKind =
  | "free"
  | "meeting"
  | "occupied"
  | "break"
  | "add"
  | "addBreak"
  | "remove"
  | "blocked"
  | "moveOut"
  | "moveIn"
  | "empty";

const CELL_STYLE: Record<CellKind, CSSProperties> = {
  free: { background: "#f1f3f5", border: "1px solid #dee2e6" },
  meeting: { background: "#40c057", border: "1px solid #2f9e44", color: "white" },
  occupied: { background: "#ffd43b", border: "1px solid #fab005" },
  break: {
    background: "repeating-linear-gradient(45deg,#a5d8ff,#a5d8ff 4px,#d0ebff 4px,#d0ebff 8px)",
    border: "1px solid #74c0fc",
  },
  add: { background: "#d3f9d8", border: "2px dashed #2f9e44", color: "#2b8a3e" },
  addBreak: { background: "#e7f5ff", border: "2px dashed #339af0", color: "#1971c2" },
  remove: { background: "#ffe3e3", border: "1px solid #ff8787", color: "#e03131", opacity: 0.8 },
  blocked: { background: "#fa5252", border: "2px solid #c92a2a", color: "white" },
  moveOut: { background: "#ffd8a8", border: "2px solid #f76707", color: "#d9480f" },
  moveIn: { background: "#7950f2", border: "2px solid #5f3dc4", color: "white" },
  empty: { background: "transparent", border: "1px dotted #ced4da" },
};
const CELL_CONTENT: Partial<Record<CellKind, string>> = {
  add: "+",
  addBreak: "+",
  remove: "×",
  blocked: "!",
  moveOut: "→",
  moveIn: "●",
};

const LEGEND: { kind: CellKind; label: string }[] = [
  { kind: "free", label: "Libre" },
  { kind: "meeting", label: "Con reunión" },
  { kind: "occupied", label: "Ocupado" },
  { kind: "break", label: "Descanso" },
  { kind: "add", label: "Se agregará" },
  { kind: "addBreak", label: "Se agregará como descanso" },
  { kind: "remove", label: "Se quitará" },
  { kind: "moveOut", label: "Reunión que se reasignará" },
  { kind: "moveIn", label: "Nuevo lugar de la reunión" },
  { kind: "blocked", label: "Reunión sin horario libre para reasignar" },
];

const CELL_W = 30;
const CELL_H = 24;
const TIME_COL_W = 104;

function Cell({ kind, title }: { kind: CellKind; title?: string }) {
  return (
    <div
      title={title}
      style={{
        width: CELL_W - 4,
        height: CELL_H - 4,
        margin: 2,
        borderRadius: 4,
        fontSize: 12,
        fontWeight: 700,
        lineHeight: `${CELL_H - 6}px`,
        textAlign: "center",
        boxSizing: "border-box",
        ...CELL_STYLE[kind],
      }}
    >
      {CELL_CONTENT[kind] || ""}
    </div>
  );
}

// ---------------------------------------------------------------- componente

export default function AgendaStructureEditor({
  eventId,
  onApplied,
}: {
  eventId: string;
  onApplied?: () => void;
}) {
  const [config, setConfig] = useState<any>(null);
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [meetingDocs, setMeetingDocs] = useState<MeetingDoc[]>([]);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [ranges, setRanges] = useState<Record<string, Range>>({});
  const [targetTablesOverride, setTargetTablesOverride] = useState<number | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [fixedWarnings, setFixedWarnings] = useState<string[] | null>(null);
  const [autoReassign, setAutoReassign] = useState(true);
  const [keepUnresolved, setKeepUnresolved] = useState(false);
  // Datos de los participantes de reuniones afectadas: nombre y horarios que bloquearon
  const [userLabels, setUserLabels] = useState<Record<string, string>>({});
  const [blockedByUser, setBlockedByUser] = useState<Map<string, Set<string>>>(new Map());

  // Suscripciones en tiempo real: evento, agenda y reuniones
  useEffect(() => {
    if (!eventId) return;
    const unsubs = [
      onSnapshot(doc(db, "events", eventId), (snap) => setConfig(snap.data()?.config || {})),
      onSnapshot(collection(db, "events", eventId, "agenda"), (snap) =>
        setSlots(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Slot, "id">) }))),
      ),
      onSnapshot(collection(db, "events", eventId, "meetings"), (snap) =>
        setMeetingDocs(snap.docs.map((d) => toMeetingDoc(d.id, d.data()))),
      ),
    ];
    return () => unsubs.forEach((u) => u());
  }, [eventId]);

  const eventDates = useMemo(() => getEventDates(config), [config]);
  const models = useMemo(
    () => (slots && config ? buildDayModels(slots, eventDates, config) : {}),
    [slots, config, eventDates],
  );
  const days = useMemo(() => Object.keys(models).sort(), [models]);
  const fallbackDay = eventDates[0] || "";
  const meetingIndex = useMemo(() => indexMeetings(meetingDocs, fallbackDay), [meetingDocs, fallbackDay]);

  const maxTableInAgenda = useMemo(
    () => (slots || []).reduce((mx, s) => Math.max(mx, Number(s.tableNumber) || 0), 0),
    [slots],
  );
  const currentTables = Number(config?.numTables) || maxTableInAgenda;
  const targetTables = targetTablesOverride ?? currentTables;

  useEffect(() => {
    if (!days.length) return;
    if (!selectedDay || !days.includes(selectedDay)) {
      setSelectedDay(days.find((d) => models[d].rows.length) || days[0]);
    }
  }, [days, models, selectedDay]);

  const sameTableOnly = config?.policies?.tableMode === "fixed";
  const buildReassign = (): ReassignOptions => ({
    enabled: autoReassign,
    sameTableOnly,
    nowMs: Date.now(),
    blocked: blockedByUser,
    keepUnresolved,
  });

  const plan = useMemo(
    () =>
      computePlan({
        models,
        ranges,
        currentTables,
        targetTables,
        meetings: meetingIndex,
        config,
        fallbackDay,
        reassign: buildReassign(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [models, ranges, currentTables, targetTables, meetingIndex, config, fallbackDay, autoReassign, keepUnresolved, sameTableOnly, blockedByUser],
  );

  // Participantes de las reuniones que caen en slots a quitar (no depende de blockedByUser,
  // así que cargar sus datos no vuelve a disparar este efecto)
  const affectedUidsKey = useMemo(() => {
    const uids = new Set<string>();
    [...plan.deletes, ...plan.kept].forEach((s) => {
      const m = activeMeetingFor(s, meetingIndex);
      if (m) meetingParticipants(m).forEach((u) => uids.add(u));
    });
    return [...uids].sort().join(",");
  }, [plan.deletes, plan.kept, meetingIndex]);

  useEffect(() => {
    const uids = affectedUidsKey ? affectedUidsKey.split(",") : [];
    const missing = uids.filter((u) => !(u in userLabels));
    if (!missing.length) return;
    let cancelled = false;
    (async () => {
      const labels: Record<string, string> = {};
      const blocked = new Map<string, Set<string>>();
      await Promise.all(
        missing.map(async (uid) => {
          try {
            const [uSnap, bSnap] = await Promise.all([
              getDoc(doc(db, "users", uid)),
              getDocs(query(collection(db, "users", uid, "blockedSlots"), where("eventId", "==", eventId))),
            ]);
            const u = uSnap.data() || {};
            const empresa = u.empresa || u.razonSocial || u.company || "";
            labels[uid] = `${u.nombre || "Asistente"}${empresa ? ` (${empresa})` : ""}`;
            blocked.set(uid, new Set(bSnap.docs.map((d) => `${d.data().date}|${d.data().startTime}`)));
          } catch (e) {
            console.warn("No se pudo leer el participante", uid, e);
            labels[uid] = uid;
          }
        }),
      );
      if (cancelled) return;
      setUserLabels((prev) => ({ ...prev, ...labels }));
      if ([...blocked.values()].some((s) => s.size)) {
        setBlockedByUser((prev) => {
          const next = new Map(prev);
          blocked.forEach((v, k) => next.set(k, v));
          return next;
        });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [affectedUidsKey, eventId]);

  const meetingLabel = (m: MeetingDoc) =>
    meetingParticipants(m)
      .map((u) => userLabels[u] || "…")
      .join(" · ");
  const tableLabel = (t: number | string) => (config?.tableNames || [])[Number(t) - 1] || `Mesa ${t}`;

  const model = selectedDay ? models[selectedDay] : undefined;
  const range = model ? ranges[model.day] ?? model.defaultRange : undefined;

  const hasChanges = plan.creates.length > 0 || plan.deletes.length > 0 || targetTables !== currentTables || plan.days.length > 0;
  const canSave = hasChanges && plan.blockers.length === 0 && plan.emptyDays.length === 0 && targetTables >= 1;

  // ------------------------------------------------ acciones de jornada

  const setDayRange = (day: string, r: Range) => {
    const m = models[day];
    setRanges((prev) => {
      const next = { ...prev };
      if (m && sameRange(r, m.defaultRange)) delete next[day];
      else next[day] = r;
      return next;
    });
  };

  const stepStart = (dir: -1 | 1) => {
    if (!model || !range) return;
    const opts = model.startOpts.filter((o) => o < range.end);
    const i = opts.indexOf(range.start);
    const ni = i + dir;
    if (i < 0 || ni < 0 || ni >= opts.length) return;
    setDayRange(model.day, { ...range, start: opts[ni] });
  };
  const stepEnd = (dir: -1 | 1) => {
    if (!model || !range) return;
    const opts = model.endOpts.filter((o) => o > range.start);
    const i = opts.indexOf(range.end);
    const ni = i + dir;
    if (i < 0 || ni < 0 || ni >= opts.length) return;
    setDayRange(model.day, { ...range, end: opts[ni] });
  };

  const applyToAllDays = () => {
    if (!range) return;
    days.forEach((d) => {
      const m = models[d];
      if (!m.rows.length) return;
      const start = closest(m.startOpts, range.start);
      const end = closest(m.endOpts.filter((o) => o > start), range.end);
      if (end !== undefined) setDayRange(d, { start, end });
    });
  };

  const discard = () => {
    setRanges({});
    setTargetTablesOverride(null);
  };

  // ------------------------------------------------ confirmación y guardado

  const openConfirm = async () => {
    setConfirmOpen(true);
    setFixedWarnings(null);
    if (targetTables >= currentTables) {
      setFixedWarnings([]);
      return;
    }
    // Empresas / asistentes con mesa fija en una mesa que se va a quitar
    try {
      const removedTables = new Set<string>();
      for (let t = targetTables + 1; t <= currentTables; t++) removedTables.add(String(t));
      const [companiesSnap, usersSnap] = await Promise.all([
        getDocs(collection(db, "events", eventId, "companies")),
        getDocs(query(collection(db, "users"), where("eventId", "==", eventId))),
      ]);
      const warnings: string[] = [];
      companiesSnap.docs.forEach((d) => {
        const c = d.data();
        if (c.fixedTable && removedTables.has(String(c.fixedTable))) {
          warnings.push(`Mesa ${c.fixedTable}: empresa ${c.razonSocial || d.id}`);
        }
      });
      usersSnap.docs.forEach((d) => {
        const u = d.data();
        if (u.fixedTable && removedTables.has(String(u.fixedTable))) {
          warnings.push(`Mesa ${u.fixedTable}: asistente ${u.nombre || d.id}`);
        }
      });
      setFixedWarnings(warnings);
    } catch (e) {
      console.error(e);
      setFixedWarnings([]);
    }
  };

  const apply = async () => {
    setApplying(true);
    try {
      // Recalcular con datos frescos: si alguien agendó entretanto en un slot a quitar, se aborta
      const [agSnap, mtSnap] = await Promise.all([
        getDocs(collection(db, "events", eventId, "agenda")),
        getDocs(collection(db, "events", eventId, "meetings")),
      ]);
      const freshSlots = agSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Slot, "id">) }));
      const freshIndex = indexMeetings(
        mtSnap.docs.map((d) => toMeetingDoc(d.id, d.data())),
        fallbackDay,
      );
      const freshModels = buildDayModels(freshSlots, eventDates, config);
      const fresh = computePlan({
        models: freshModels,
        ranges,
        currentTables,
        targetTables,
        meetings: freshIndex,
        config,
        fallbackDay,
        reassign: buildReassign(),
      });
      if (fresh.blockers.length) {
        throw new Error(
          `${fresh.blockers.length} reunión(es) en los slots a quitar no tienen un horario libre al cual moverse (puede que se hayan agendado mientras editabas). Revisa la grilla y vuelve a intentarlo.`,
        );
      }
      if (fresh.emptyDays.length) throw new Error("Cada día debe conservar al menos un horario.");

      const agendaRef = collection(db, "events", eventId, "agenda");

      // 1) Crear los slots nuevos (con id conocido: algunos son destino de una reunión)
      const newIdByKey = new Map<string, string>();
      const creates = fresh.creates.map((slot) => {
        const id = doc(agendaRef).id;
        newIdByKey.set(`${slot.date || ""}_${toMin(slot.startTime)}_${slot.tableNumber}`, id);
        return { id, slot };
      });
      for (let i = 0; i < creates.length; i += BATCH_SIZE) {
        const batch = writeBatch(db);
        creates.slice(i, i + BATCH_SIZE).forEach(({ id, slot }) => batch.set(doc(agendaRef, id), slot));
        await batch.commit();
      }

      // 2) Reasignar las reuniones afectadas (cada una en su transacción; su slot de
      //    origen se borra dentro de la misma transacción)
      const failedMoves: string[] = [];
      for (const mv of fresh.moves) {
        const targetId = mv.to.slotId || newIdByKey.get(mv.to.key);
        try {
          if (!targetId) throw new Error("no se encontró el slot destino");
          await moveMeetingTx(eventId, mv, targetId);
        } catch (e: any) {
          console.error("No se pudo reasignar la reunión", mv.meeting.id, e);
          failedMoves.push(`${mv.from.startTime} ${tableLabel(mv.from.tableNumber)}: ${e?.message || e}`);
        }
      }

      // 3) Borrar los slots libres que salen (los de reuniones movidas ya se borraron;
      //    si una reunión no se pudo mover, su slot se conserva)
      const toDelete = fresh.deletes.filter((s) => !fresh.moveFromIds.has(s.id));
      for (let i = 0; i < toDelete.length; i += BATCH_SIZE) {
        const batch = writeBatch(db);
        toDelete.slice(i, i + BATCH_SIZE).forEach((s) => batch.delete(doc(agendaRef, s.id)));
        await batch.commit();
      }

      // Mantener la configuración del evento alineada con la agenda
      const update: Record<string, unknown> = {};
      if (targetTables !== currentTables) {
        const names: string[] = config?.tableNames || [];
        update["config.numTables"] = targetTables;
        update["config.tableNames"] = Array.from({ length: targetTables }, (_, i) => names[i] || `Mesa ${i + 1}`);
      }
      if (config?.dailyConfig) {
        fresh.days.forEach((pd) => {
          const m = freshModels[pd.day];
          if (!m || !pd.day) return;
          const { kept, added } = resolveDay(m, pd.to);
          const starts = [...kept.map((r) => r.start), ...added.map((r) => r.start)];
          if (!starts.length) return;
          const first = Math.min(...starts);
          const lastStart = Math.max(...starts);
          update[`config.dailyConfig.${pd.day}.startTime`] = toTime(first);
          update[`config.dailyConfig.${pd.day}.endTime`] = toTime(Math.min(lastStart + m.block, DAY_END - 1));
        });
      }
      if (Object.keys(update).length) await updateDoc(doc(db, "events", eventId), update);

      const movedOk = fresh.moves.length - failedMoves.length;
      const deletedCount = toDelete.length + movedOk;
      notifications.show({
        color: failedMoves.length ? "orange" : "teal",
        title: failedMoves.length ? "Agenda actualizada con advertencias" : "Agenda actualizada",
        autoClose: failedMoves.length ? false : 6000,
        message:
          `${fresh.creates.length} slots creados, ${deletedCount} eliminados` +
          (fresh.moves.length ? `, ${movedOk} reunión(es) reasignada(s)` : "") +
          "." +
          (failedMoves.length
            ? ` No se pudieron mover ${failedMoves.length} (sus slots se conservaron): ${failedMoves.join("; ")}`
            : ""),
      });
      setConfirmOpen(false);
      discard();
      onApplied?.();
    } catch (e: any) {
      console.error(e);
      notifications.show({ color: "red", title: "No se aplicaron los cambios", message: e?.message || String(e) });
    } finally {
      setApplying(false);
    }
  };

  // ------------------------------------------------ render

  if (!config || !slots) {
    return (
      <Group justify="center" py="xl">
        <Loader />
      </Group>
    );
  }

  if (!days.length || !slots.length) {
    return (
      <Alert color="blue" title="Aún no hay agenda">
        Genera la agenda desde la configuración del evento; luego podrás ajustar la jornada y las mesas aquí.
      </Alert>
    );
  }

  const tableNames: string[] = config?.tableNames || [];
  const cols = Math.max(currentTables, targetTables);
  const dayAddKeys = (selectedDay && plan.addKeys[selectedDay]) || new Map<string, "free" | "break">();

  // Filas visibles: existentes + nuevas del día seleccionado
  const displayRows: { start: number; end: number; row?: Row; isNew: boolean; isRemoved: boolean }[] = [];
  if (model && range) {
    const { removed, added } = resolveDay(model, range);
    const removedSet = new Set(removed);
    model.rows.forEach((row) =>
      displayRows.push({ start: row.start, end: row.end, row, isNew: false, isRemoved: removedSet.has(row) }),
    );
    added.forEach((r) => displayRows.push({ ...r, isNew: true, isRemoved: false }));
    displayRows.sort((a, b) => a.start - b.start);
  }

  const cellFor = (dr: (typeof displayRows)[number], table: number): { kind: CellKind; title: string } => {
    const label = `${toTime(dr.start)} – ${tableNames[table - 1] || `Mesa ${table}`}`;
    const incoming = plan.moveToKeys.get(`${selectedDay}_${dr.start}_${table}`);
    if (incoming) {
      return {
        kind: "moveIn",
        title: `${label}: aquí se moverá la reunión de ${meetingLabel(incoming.meeting)} (antes ${incoming.from.startTime}, ${tableLabel(incoming.from.tableNumber)})`,
      };
    }
    const addKind = dayAddKeys.get(`${dr.start}_${table}`);
    if (addKind) return { kind: addKind === "break" ? "addBreak" : "add", title: `${label}: se agregará${addKind === "break" ? " (descanso)" : ""}` };
    const slot = dr.row?.slots.find((s) => Number(s.tableNumber) === table);
    if (!slot) return { kind: "empty", title: `${label}: sin slot` };
    const outgoing = plan.moveFromIds.get(slot.id);
    if (outgoing) {
      return {
        kind: "moveOut",
        title: `${label}: la reunión de ${meetingLabel(outgoing.meeting)} se moverá a ${outgoing.to.startTime}, ${tableLabel(outgoing.to.table)}`,
      };
    }
    if (plan.blockerIds.has(slot.id) || plan.keptIds.has(slot.id)) {
      const m = activeMeetingFor(slot, meetingIndex);
      const who = m ? ` de ${meetingLabel(m)}` : "";
      const why = plan.reasons.get(slot.id) || "sin horario libre";
      return plan.keptIds.has(slot.id)
        ? { kind: "meeting", title: `${label}: se conserva con su reunión${who} (${why})` }
        : { kind: "blocked", title: `${label}: reunión${who} no se puede reasignar: ${why}` };
    }
    if (plan.deleteIds.has(slot.id)) return { kind: "remove", title: `${label}: se quitará` };
    if (slot.isBreak) return { kind: "break", title: `${label}: descanso` };
    const current = activeMeetingFor(slot, meetingIndex);
    if (current) {
      return { kind: "meeting", title: `${label}: con reunión${current.status ? ` (${current.status})` : ""}` };
    }
    if (slot.meetingId || slot.available === false) return { kind: "occupied", title: `${label}: ocupado sin reunión activa` };
    return { kind: "free", title: `${label}: libre` };
  };

  const startOptions = model ? model.startOpts.filter((o) => range && o < range.end) : [];
  const endOptions = model ? model.endOpts.filter((o) => range && o > range.start) : [];
  const dayChanged = !!(model && ranges[model.day]);
  const rowsNow = model ? model.rows.length : 0;
  const rowsAfter = displayRows.filter((r) => !r.isRemoved).length;

  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        {/* ---------------- Jornada ---------------- */}
        <Card withBorder radius="md" padding="md">
          <Group gap="xs" mb="sm">
            <IconClockHour4 size={20} />
            <Title order={4}>Jornada del día</Title>
            {dayChanged && <Badge color="orange" variant="light">Con cambios</Badge>}
          </Group>

          {days.length > 1 && (
            <Select
              label="Día"
              mb="sm"
              data={days.map((d) => ({
                value: d,
                label: `${formatDay(d)}${ranges[d] ? "  • modificado" : ""}${models[d].rows.length ? "" : "  (sin agenda)"}`,
              }))}
              value={selectedDay}
              onChange={setSelectedDay}
              allowDeselect={false}
            />
          )}

          {model && model.rows.length && range ? (
            <Stack gap="sm">
              <Group align="flex-end" gap="xs" wrap="nowrap">
                <Select
                  label="Empieza a las"
                  data={startOptions.map((o) => ({ value: String(o), label: toTime(o) }))}
                  value={String(range.start)}
                  onChange={(v) => v && setDayRange(model.day, { ...range, start: Number(v) })}
                  allowDeselect={false}
                  style={{ flex: 1 }}
                  maxDropdownHeight={260}
                />
                <Tooltip label="Agregar un horario al inicio">
                  <ActionIcon size="lg" variant="light" color="teal" onClick={() => stepStart(-1)} disabled={startOptions.indexOf(range.start) <= 0}>
                    <IconPlus size={18} />
                  </ActionIcon>
                </Tooltip>
                <Tooltip label="Quitar el primer horario">
                  <ActionIcon size="lg" variant="light" color="red" onClick={() => stepStart(1)} disabled={startOptions.indexOf(range.start) >= startOptions.length - 1}>
                    <IconMinus size={18} />
                  </ActionIcon>
                </Tooltip>
              </Group>

              <Group align="flex-end" gap="xs" wrap="nowrap">
                <Select
                  label="Termina a las (fin de la última reunión)"
                  data={endOptions.map((o) => ({ value: String(o), label: toTime(o) }))}
                  value={String(range.end)}
                  onChange={(v) => v && setDayRange(model.day, { ...range, end: Number(v) })}
                  allowDeselect={false}
                  style={{ flex: 1 }}
                  maxDropdownHeight={260}
                />
                <Tooltip label="Agregar un horario al final">
                  <ActionIcon size="lg" variant="light" color="teal" onClick={() => stepEnd(1)} disabled={endOptions.indexOf(range.end) >= endOptions.length - 1}>
                    <IconPlus size={18} />
                  </ActionIcon>
                </Tooltip>
                <Tooltip label="Quitar el último horario">
                  <ActionIcon size="lg" variant="light" color="red" onClick={() => stepEnd(-1)} disabled={endOptions.indexOf(range.end) <= 0}>
                    <IconMinus size={18} />
                  </ActionIcon>
                </Tooltip>
              </Group>

              <Text size="sm" c="dimmed">
                Reuniones de {model.dur} min{model.block > model.dur ? ` + ${model.block - model.dur} min de pausa` : ""}.{" "}
                Horarios: <b>{rowsNow}</b>
                {rowsAfter !== rowsNow && (
                  <>
                    {" "}→ <b style={{ color: rowsAfter > rowsNow ? "#2b8a3e" : "#e03131" }}>{rowsAfter}</b>
                  </>
                )}
              </Text>

              <Group gap="xs">
                {days.length > 1 && (
                  <Button size="xs" variant="light" leftSection={<IconCopy size={14} />} onClick={applyToAllDays}>
                    Usar este horario en todos los días
                  </Button>
                )}
                {dayChanged && (
                  <Button size="xs" variant="subtle" color="gray" leftSection={<IconArrowBackUp size={14} />} onClick={() => setDayRange(model.day, model.defaultRange)}>
                    Restablecer este día
                  </Button>
                )}
              </Group>
            </Stack>
          ) : (
            <Alert color="gray">Este día no tiene slots en la agenda; genérala primero desde la configuración.</Alert>
          )}
        </Card>

        {/* ---------------- Mesas ---------------- */}
        <Card withBorder radius="md" padding="md">
          <Group gap="xs" mb="sm">
            <IconTable size={20} />
            <Title order={4}>Mesas</Title>
            {targetTables !== currentTables && <Badge color="orange" variant="light">Con cambios</Badge>}
          </Group>

          <Group justify="center" gap="lg" my="md">
            <Tooltip label="Quitar la última mesa">
              <ActionIcon size={48} radius="xl" variant="light" color="red" onClick={() => setTargetTablesOverride(Math.max(1, targetTables - 1))} disabled={targetTables <= 1}>
                <IconMinus size={26} />
              </ActionIcon>
            </Tooltip>
            <Stack gap={0} align="center">
              <Text fz={40} fw={800} lh={1} c={targetTables > currentTables ? "teal.7" : targetTables < currentTables ? "red.7" : undefined}>
                {targetTables}
              </Text>
              <Text size="xs" c="dimmed">
                {targetTables === currentTables ? "mesas" : `antes ${currentTables}`}
              </Text>
            </Stack>
            <Tooltip label="Añadir una mesa">
              <ActionIcon size={48} radius="xl" variant="light" color="teal" onClick={() => setTargetTablesOverride(targetTables + 1)}>
                <IconPlus size={26} />
              </ActionIcon>
            </Tooltip>
          </Group>

          <Text size="sm" c="dimmed">
            Las mesas nuevas se crean en todos los días con los mismos horarios de las demás (incluidos los descansos).
            Al quitar, se eliminan las últimas mesas; sus reuniones se reasignan a otra mesa libre.
          </Text>
          {targetTables > currentTables && (
            <Text size="sm" mt="xs" c="teal.8">
              Se añadirán: {Array.from({ length: targetTables - currentTables }, (_, i) => `Mesa ${currentTables + i + 1}`).join(", ")}
            </Text>
          )}
          {targetTables < currentTables && (
            <Text size="sm" mt="xs" c="red.8">
              Se quitarán:{" "}
              {Array.from({ length: currentTables - targetTables }, (_, i) => tableNames[targetTables + i] || `Mesa ${targetTables + i + 1}`).join(", ")}
            </Text>
          )}
          {maxTableInAgenda > currentTables && (
            <Text size="xs" mt="xs" c="orange.8">
              Hay slots con número de mesa mayor a {currentTables} (hasta {maxTableInAgenda}) que no aparecen en la matriz.
            </Text>
          )}
        </Card>
      </SimpleGrid>

      {/* ---------------- Resumen y guardar ---------------- */}
      <Card withBorder radius="md" padding="sm" style={{ position: "sticky", top: 0, zIndex: 5 }}>
        <Group justify="space-between" wrap="wrap" gap="sm">
          <Group gap="xs">
            {hasChanges ? (
              <>
                <Badge color="teal" variant="light" size="lg">+{plan.creates.length} slots</Badge>
                <Badge color="red" variant="light" size="lg">−{plan.deletes.length} slots</Badge>
                {plan.days.length > 0 && <Badge variant="light" size="lg">{plan.days.length} día(s) con jornada modificada</Badge>}
                {targetTables !== currentTables && <Badge color="grape" variant="light" size="lg">Mesas {currentTables} → {targetTables}</Badge>}
                {plan.moves.length > 0 && (
                  <Badge color="violet" variant="filled" size="lg">{plan.moves.length} reunión(es) se reasignarán</Badge>
                )}
              </>
            ) : (
              <Text size="sm" c="dimmed">Sin cambios pendientes. Usa los botones + / − para ajustar la jornada o las mesas.</Text>
            )}
          </Group>
          <Group gap="xs">
            <Button variant="default" leftSection={<IconArrowBackUp size={16} />} onClick={discard} disabled={!hasChanges || applying}>
              Descartar
            </Button>
            <Button leftSection={<IconDeviceFloppy size={16} />} onClick={openConfirm} disabled={!canSave} loading={applying}>
              Guardar cambios
            </Button>
          </Group>
        </Group>
        {hasChanges && !canSave && (
          <Text size="sm" c="red.7" mt={6} ta="right">
            No se puede guardar:{" "}
            {[
              plan.blockers.length ? `${plan.blockers.length} reunión(es) sin lugar para reasignar (ver abajo)` : "",
              plan.emptyDays.length ? "algún día quedaría sin horarios" : "",
              targetTables < 1 ? "debe haber al menos una mesa" : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        )}

        <Switch
          mt="sm"
          checked={autoReassign}
          onChange={(e) => setAutoReassign(e.currentTarget.checked)}
          label="Reasignar automáticamente las reuniones de los slots que se quitan"
          description={
            sameTableOnly
              ? "Se mueven al horario libre más cercano del mismo día en la misma mesa (el evento usa mesa fija por empresa)."
              : "Se mueven al horario libre más cercano del mismo día: primero en la misma mesa y, si no hay, en otra mesa. Se respeta que ninguno de los participantes tenga otra reunión a esa hora."
          }
        />

        {plan.moves.length > 0 && (
          <Alert mt="sm" color="violet" variant="light" title="Reuniones que se reasignarán">
            <List size="sm">
              {plan.moves.slice(0, 8).map((mv) => (
                <List.Item key={mv.meeting.id}>
                  {meetingLabel(mv.meeting)}: {formatDay(mv.to.day)} {mv.from.startTime} {tableLabel(mv.from.tableNumber)} →{" "}
                  <b>
                    {mv.to.startTime} {tableLabel(mv.to.table)}
                  </b>
                </List.Item>
              ))}
              {plan.moves.length > 8 && <List.Item>… y {plan.moves.length - 8} más</List.Item>}
            </List>
          </Alert>
        )}

        {(plan.blockers.length > 0 || plan.kept.length > 0) && (() => {
          const list = plan.blockers.length ? plan.blockers : plan.kept;
          return (
            <Alert
              mt="sm"
              color={plan.blockers.length ? "red" : "orange"}
              icon={<IconAlertTriangle size={18} />}
              title={plan.blockers.length ? "Reuniones que no se pueden reasignar" : "Slots que se conservarán con su reunión"}
            >
              <Text size="sm">
                {plan.blockers.length
                  ? `${list.length} reunión(es) no tienen a dónde moverse, por eso no se puede guardar. Puedes cancelarlas o moverlas desde la matriz, ajustar el cambio, o conservar sus slots:`
                  : `${list.length} reunión(es) no tenían a dónde moverse: sus slots se conservan tal cual y el resto de cambios sí se aplica.`}
              </Text>
              <List size="sm" mt={4}>
                {list.slice(0, 10).map((s) => {
                  const m = activeMeetingFor(s, meetingIndex);
                  return (
                    <List.Item key={s.id}>
                      <b>
                        {formatDay(s.date || "")} · {s.startTime} · {tableLabel(s.tableNumber)}
                      </b>
                      {m ? ` · ${meetingLabel(m)}` : ""}
                      <Text span size="xs" c="dimmed">
                        {" "}— {plan.reasons.get(s.id) || "sin horario libre"}
                      </Text>
                    </List.Item>
                  );
                })}
                {list.length > 10 && <List.Item>… y {list.length - 10} más</List.Item>}
              </List>
              <Checkbox
                mt="sm"
                checked={keepUnresolved}
                onChange={(e) => setKeepUnresolved(e.currentTarget.checked)}
                label="Conservar los slots de estas reuniones (no se borran) y guardar el resto de los cambios"
                description={
                  targetTables < currentTables
                    ? "Ojo: si el slot es de una mesa que se quita, esa reunión no se verá en la matriz hasta que la muevas."
                    : undefined
                }
              />
            </Alert>
          );
        })()}
        {plan.emptyDays.length > 0 && (
          <Alert mt="sm" color="orange" icon={<IconAlertTriangle size={18} />}>
            Cada día debe conservar al menos un horario ({plan.emptyDays.map(formatDay).join(", ")}).
          </Alert>
        )}
      </Card>

      {/* ---------------- Grilla visual ---------------- */}
      {model && model.rows.length > 0 && (
        <Card withBorder radius="md" padding="sm">
          <Group justify="space-between" mb="xs" wrap="wrap">
            <Text fw={600}>
              {formatDay(model.day)} · {displayRows.length} horarios × {cols} mesas
            </Text>
            <Group gap="sm" wrap="wrap">
              {LEGEND.map((l) => (
                <Group key={l.kind} gap={4} wrap="nowrap">
                  <Cell kind={l.kind} />
                  <Text size="xs">{l.label}</Text>
                </Group>
              ))}
            </Group>
          </Group>

          <ScrollArea type="auto" offsetScrollbars>
            <Box style={{ display: "inline-block", minWidth: "100%" }}>
              {/* Encabezado de mesas */}
              <div style={{ display: "flex", position: "sticky", top: 0 }}>
                <div style={{ width: TIME_COL_W, flexShrink: 0, position: "sticky", left: 0, background: "white", zIndex: 2 }} />
                {Array.from({ length: cols }, (_, i) => {
                  const t = i + 1;
                  const isNew = t > currentTables;
                  const isGone = t > targetTables;
                  return (
                    <div
                      key={t}
                      title={tableNames[i] || `Mesa ${t}`}
                      style={{
                        width: CELL_W,
                        flexShrink: 0,
                        textAlign: "center",
                        fontSize: 11,
                        fontWeight: 700,
                        color: isGone ? "#e03131" : isNew ? "#2b8a3e" : "#495057",
                        textDecoration: isGone ? "line-through" : undefined,
                      }}
                    >
                      {t}
                    </div>
                  );
                })}
              </div>

              {displayRows.map((dr) => (
                <div key={dr.start} style={{ display: "flex", alignItems: "center" }}>
                  <div
                    style={{
                      width: TIME_COL_W,
                      flexShrink: 0,
                      position: "sticky",
                      left: 0,
                      background: dr.isNew ? "#ebfbee" : dr.isRemoved ? "#fff5f5" : "white",
                      zIndex: 1,
                      fontSize: 12,
                      fontFamily: "monospace",
                      paddingRight: 6,
                      color: dr.isNew ? "#2b8a3e" : dr.isRemoved ? "#e03131" : "#212529",
                      textDecoration: dr.isRemoved ? "line-through" : undefined,
                      fontWeight: dr.isNew || dr.isRemoved ? 700 : 400,
                    }}
                  >
                    {dr.isNew ? "+ " : dr.isRemoved ? "− " : "  "}
                    {toTime(dr.start)}–{toTime(dr.end)}
                  </div>
                  {Array.from({ length: cols }, (_, i) => {
                    const { kind, title } = cellFor(dr, i + 1);
                    return (
                      <div key={i} style={{ width: CELL_W, flexShrink: 0 }}>
                        <Cell kind={kind} title={title} />
                      </div>
                    );
                  })}
                </div>
              ))}
            </Box>
          </ScrollArea>
        </Card>
      )}

      {/* ---------------- Confirmación ---------------- */}
      <Modal opened={confirmOpen} onClose={() => !applying && setConfirmOpen(false)} title="Confirmar cambios en la agenda" centered size="lg">
        <Stack gap="sm">
          <List size="sm" spacing={4}>
            {plan.days.map((pd) => (
              <List.Item key={pd.day}>
                <b>{formatDay(pd.day)}</b>: {toTime(pd.from.start)}–{toTime(pd.from.end)} → {toTime(pd.to.start)}–{toTime(pd.to.end)}
                {pd.addedRows > 0 && <Text span c="teal.8"> (+{pd.addedRows} horarios)</Text>}
                {pd.removedRows > 0 && <Text span c="red.8"> (−{pd.removedRows} horarios)</Text>}
              </List.Item>
            ))}
            {targetTables !== currentTables && (
              <List.Item>
                <b>Mesas</b>: {currentTables} → {targetTables}
              </List.Item>
            )}
            <List.Item>
              Se crearán <b>{plan.creates.length}</b> slots y se eliminarán <b>{plan.deletes.length}</b> slots.
            </List.Item>
            {plan.moves.length > 0 && (
              <List.Item>
                Se reasignarán <b>{plan.moves.length}</b> reunión(es) al horario libre más cercano (los participantes las verán
                con la nueva hora/mesa en su agenda; no se envía notificación).
              </List.Item>
            )}
            {plan.kept.length > 0 && (
              <List.Item>
                Se conservarán <b>{plan.kept.length}</b> slot(s) con reunión que no tenían a dónde moverse.
              </List.Item>
            )}
          </List>

          {fixedWarnings === null && (
            <Group gap="xs">
              <Loader size="xs" />
              <Text size="sm" c="dimmed">Revisando mesas fijas asignadas…</Text>
            </Group>
          )}
          {fixedWarnings && fixedWarnings.length > 0 && (
            <Alert color="orange" icon={<IconAlertTriangle size={18} />} title="Mesas fijas asignadas">
              <Text size="sm">Estas asignaciones apuntan a mesas que se van a quitar; tendrás que reasignarlas:</Text>
              <List size="sm" mt={4}>
                {fixedWarnings.slice(0, 10).map((w) => (
                  <List.Item key={w}>{w}</List.Item>
                ))}
                {fixedWarnings.length > 10 && <List.Item>… y {fixedWarnings.length - 10} más</List.Item>}
              </List>
            </Alert>
          )}

          <Text size="xs" c="dimmed">
            Antes de escribir se vuelve a leer la agenda y se recalcula la reasignación. Cada reunión se mueve en una
            transacción que verifica que el destino siga libre; si alguna no se puede mover, su slot se conserva y se te avisa.
          </Text>

          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirmOpen(false)} disabled={applying}>
              Cancelar
            </Button>
            <Button onClick={apply} loading={applying} disabled={fixedWarnings === null}>
              Aplicar cambios
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
