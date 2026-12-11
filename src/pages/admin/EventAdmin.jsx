/* eslint-disable react-hooks/exhaustive-deps */
import { useState, useEffect } from "react";
import {
  Container,
  Title,
  Button,
  Card,
  Text,
  Group,
  Loader,
  Center,
  Image,
  Alert,
  Stack,
  Badge,
  Tabs,
  SimpleGrid,
  Modal,
  Table,
  ScrollArea,
  SegmentedControl,
  Select,
  TextInput,
  NumberInput,
} from "@mantine/core";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  getDocs,
  query,
  where,
  writeBatch,
} from "firebase/firestore";
import { db } from "../../firebase/firebaseConfig";
import { sendWhatsAppMessage, sendMeetingConfirmation } from "../../utils/whatsappService";
import EditEventConfigModal from "./EditEventConfigModal";
import ManualMeetingModal from "./ManualMeetingModal";
import MeetingsListModal from "./MeetingsListModal";
import AttendeesList from "./AttendeesList";
import { useParams, Link, useNavigate } from "react-router-dom";
import { useContext } from "react";
import { AdminAuthContext } from "../../context/AdminAuthContext";
import * as XLSX from "xlsx";
import ExternalMeetingModal from "./ExternalMeetingModal";

import SendWaRemindersModal from "./SendWaRemindersModal";
import { isComprador, isVendedor } from "../../utils/attendeeRole";
import EventLandingQrModal from "./EventLandingQrModal";
import WaCampaignsTab from "./waCampaigns/WaCampaignsTab";

// Crea documentos nuevos en events/{eventId}/agenda usando writeBatch en vez de
// un addDoc secuencial por slot (que en agendas grandes tarda minutos por hacer
// un round-trip de red por cada documento). El límite de Firestore es 500
// operaciones por batch, por eso se parte en chunks.
const BATCH_CHUNK_SIZE = 450;
async function batchCreateAgendaSlots(eventId, slots) {
  const agendaRef = collection(db, "events", eventId, "agenda");
  for (let i = 0; i < slots.length; i += BATCH_CHUNK_SIZE) {
    const batch = writeBatch(db);
    for (const slotData of slots.slice(i, i + BATCH_CHUNK_SIZE)) {
      batch.set(doc(agendaRef), slotData);
    }
    await batch.commit();
  }
}

// Igual que batchCreateAgendaSlots pero para borrar: reemplaza un deleteDoc
// secuencial (un round-trip de red por documento) por writeBatch en chunks.
async function batchDeleteDocs(refs) {
  for (let i = 0; i < refs.length; i += BATCH_CHUNK_SIZE) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + BATCH_CHUNK_SIZE)) {
      batch.delete(ref);
    }
    await batch.commit();
  }
}

const EventAdmin = () => {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const { adminUser, isSuperAdmin } = useContext(AdminAuthContext);
  const [event, setEvent] = useState(null);
  const [globalMessage, setGlobalMessage] = useState("");
  const [editConfigModalOpened, setEditConfigModalOpened] = useState(false);
  const [manualMeetingModalOpened, setManualMeetingModalOpened] =
    useState(false);
  const [externalMeetingModalOpened, setExternalMeetingModalOpened] = useState(false);
  const [meetingsModalOpened, setMeetingsModalOpened] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [attendees, setAttendees] = useState([]);
  const [, setAttendeesLoading] = useState(false);

  // Estado para reuniones huérfanas
  const [orphanedMeetingsModalOpened, setOrphanedMeetingsModalOpened] = useState(false);
  const [orphanedMeetings, setOrphanedMeetings] = useState([]);
  const [checkingOrphans, setCheckingOrphans] = useState(false);

  // Estado para importar reuniones desde JSON
  const [importMeetingsModalOpened, setImportMeetingsModalOpened] = useState(false);
  const [importMeetingsJson, setImportMeetingsJson] = useState("");
  const [importMeetingsPreview, setImportMeetingsPreview] = useState([]);
  const [importMeetingsError, setImportMeetingsError] = useState("");
  const [importingMeetings, setImportingMeetings] = useState(false);
  const [importMeetingsResult, setImportMeetingsResult] = useState(null);
  const [deletingOrphan, setDeletingOrphan] = useState(null);
  const [notifyingMeetings, setNotifyingMeetings] = useState(false);
  const [notifyModalOpened, setNotifyModalOpened] = useState(false);
  const [notifyTarget, setNotifyTarget] = useState("ambos"); // "compradores" | "vendedores" | "ambos"
  const [notifyLog, setNotifyLog] = useState([]); // { nombre, empresa, tipo, status: "ok"|"fail"|"skip", meetingId }
  const [notifyRunning, setNotifyRunning] = useState(false);
  const [notifyDone, setNotifyDone] = useState(false);

  // Estado para expandir agenda
  const [expandAgendaModalOpened, setExpandAgendaModalOpened] = useState(false);
  const [expandDate, setExpandDate] = useState(null);
  const [expandStartTime, setExpandStartTime] = useState("");
  const [expandEndTime, setExpandEndTime] = useState("");

  // Estado para eliminar agenda
  const [deleteAgendaModalOpened, setDeleteAgendaModalOpened] = useState(false);
  const [deleteDate, setDeleteDate] = useState(null);
  const [deleteStartTime, setDeleteStartTime] = useState("");
  const [deleteEndTime, setDeleteEndTime] = useState("");

  // Estado para añadir nueva mesa
  const [addTableModalOpened, setAddTableModalOpened] = useState(false);
  const [newTableNumber, setNewTableNumber] = useState("");

  const [meetingsCounts, setMeetingsCounts] = useState({
    aceptadas: 0,
    pendientes: 0,
    rechazadas: 0,
    canceladas: 0,
    realizadas: 0,
  });
  const [meetingsCountLoading, setMeetingsCountLoading] = useState(false);
  const [waRemindersModalOpened, setWaRemindersModalOpened] = useState(false);

  const [whatsappClickStats, setWhatsappClickStats] = useState(null);
  const [whatsappClickStatsLoading, setWhatsappClickStatsLoading] = useState(false);

  useEffect(() => {
    fetchEvent();
  }, [eventId]);

  const fetchEvent = async () => {
    try {
      const eventSnap = await getDoc(doc(db, "events", eventId));
      if (eventSnap.exists()) {
        const eventData = eventSnap.data();
        
        // Verificar permisos:
        let isAuthorized = isSuperAdmin;
        
        if (!isAuthorized) {
          if (eventData.organizationId) {
            const orgDoc = await getDoc(doc(db, "organizations", eventData.organizationId));
            if (orgDoc.exists()) {
              const orgData = orgDoc.data();
              isAuthorized = (orgData.owners || []).includes(adminUser?.uid);
            }
          } else {
            // Heredados
            isAuthorized = (eventData.owners || []).includes(adminUser?.uid);
          }
        }
        
        if (!isAuthorized) {
          navigate("/admin", { replace: true });
          return;
        }
        
        setEvent({ id: eventSnap.id, ...eventData });
      }
    } catch (error) {
      console.log(error);
      setGlobalMessage("Error al obtener el evento.");
    }
  };

  // Cargar asistentes del evento
  useEffect(() => {
    if (!eventId) return;
    fetchMeetingsCounts();
    fetchWhatsappClickStats();

    const fetchAttendees = async () => {
      setAttendeesLoading(true);
      try {
        const q = query(
          collection(db, "users"),
          where("eventId", "==", eventId),
        );
        const snap = await getDocs(q);
        setAttendees(
          snap.docs.map((d) => ({
            id: d.id,
            ...d.data(),
          })),
        );
      } catch (e) {
        console.log(e);
        setGlobalMessage("Error al obtener asistentes.");
      }
      setAttendeesLoading(false);
    };
    fetchAttendees();
  }, [eventId]);

  // Funciones auxiliares para agenda
  const timeToMinutes = (timeStr) => {
    const [hours, minutes] = timeStr.split(":").map(Number);
    return hours * 60 + minutes;
  };

  const minutesToTime = (minutes) => {
    const hrs = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return `${hrs.toString().padStart(2, "0")}:${mins
      .toString()
      .padStart(2, "0")}`;
  };

  const isWithinBreakBlock = (slotStart, slotEnd, breakBlocks) => {
    if (!Array.isArray(breakBlocks)) return false;
    return breakBlocks.some((block) => {
      if (!block.start || !block.end) return false;
      const blockStart = timeToMinutes(block.start);
      const blockEnd = timeToMinutes(block.end);
      return (
        (slotStart >= blockStart && slotStart < blockEnd) ||
        (slotEnd > blockStart && slotEnd <= blockEnd) ||
        (slotStart <= blockStart && slotEnd >= blockEnd)
      );
    });
  };

  // Generar la agenda para un evento (se asigna eventId a cada slot)
  const generateAgendaForEvent = async () => {
    try {
      setActionLoading(true);
      const {
        meetingDuration,
        breakTime,
        numTables,
        dailyConfig,
        eventDates,
        eventDate,
        // Fallback para eventos antiguos
        startTime: globalStartTime,
        endTime: globalEndTime,
        breakBlocks: globalBreakBlocks = [],
      } = event.config;

      const slotsToCreate = [];

      // Determinar los días a procesar
      const daysToProcess = dailyConfig
        ? Object.entries(dailyConfig)
        : eventDates?.length
          ? eventDates.map(date => [date, { startTime: globalStartTime, endTime: globalEndTime, breakBlocks: globalBreakBlocks }])
          : [[eventDate, { startTime: globalStartTime, endTime: globalEndTime, breakBlocks: globalBreakBlocks }]];

      // Generar slots para cada día
      for (const [date, dayConfig] of daysToProcess) {
        const { startTime, endTime, breakBlocks = [] } = dayConfig;

        const blockLength = meetingDuration + breakTime;

        // Dividir el día en segmentos separados por los breaks
        // Ej: 8:30-10:30, 11:00-13:00 (si hay break 10:30-11:00)
        const sortedBreaks = [...breakBlocks]
          .filter((b) => b.start && b.end)
          .map((b) => ({ start: timeToMinutes(b.start), end: timeToMinutes(b.end) }))
          .sort((a, b) => a.start - b.start);

        // Construir lista de segmentos [segStart, segEnd]
        const segments = [];
        let segStart = timeToMinutes(startTime);
        const dayEnd = timeToMinutes(endTime);
        for (const br of sortedBreaks) {
          if (br.start > segStart) segments.push([segStart, br.start]);
          segStart = br.end;
        }
        if (segStart < dayEnd) segments.push([segStart, dayEnd]);

        // Generar slots dentro de cada segmento
        for (const [segBegin, segEnd] of segments) {
          const totalSlots = Math.floor((segEnd - segBegin) / blockLength);
          for (let slot = 0; slot < totalSlots; slot++) {
            const slotStart = segBegin + slot * blockLength;
            const slotEnd = slotStart + meetingDuration;
            const slotStartTime = minutesToTime(slotStart);
            const slotEndTime = minutesToTime(slotEnd);

            for (let tableNumber = 1; tableNumber <= numTables; tableNumber++) {
              slotsToCreate.push({
                date,
                tableNumber,
                startTime: slotStartTime,
                endTime: slotEndTime,
                available: true,
              });
            }
          }
        }
      }

      await batchCreateAgendaSlots(event.id, slotsToCreate);

      setGlobalMessage(
        `Agenda generada: ${slotsToCreate.length} slots creados para el evento ${event.eventName}.`,
      );
    } catch (error) {
      console.log(error);
      setGlobalMessage("Error al generar la agenda.");
    } finally {
      setActionLoading(false);
      setExpandAgendaModalOpened(false);
    }
  };

  // Añadir una nueva mesa copiando la estructura de slots existentes
  const handleAddNewTable = async () => {
    try {
      setActionLoading(true);
      const tableNum = parseInt(newTableNumber, 10);
      if (isNaN(tableNum) || tableNum <= 0) {
        setGlobalMessage("Ingresa un número de mesa válido.");
        return;
      }

      // Cargar agenda existente
      const agendaSnap = await getDocs(collection(db, "events", event.id, "agenda"));
      const existingSlots = agendaSnap.docs.map(d => d.data());

      if (existingSlots.length === 0) {
        setGlobalMessage("No hay una agenda generada de donde copiar los horarios.");
        return;
      }

      // Comprobar si la mesa ya existe
      const tableExists = existingSlots.some(s => s.tableNumber === tableNum);
      if (tableExists) {
        setGlobalMessage(`La mesa ${tableNum} ya tiene slots en la agenda.`);
        return;
      }

      // Encontrar todos los horarios únicos (fecha, inicio, fin)
      const uniqueTimes = new Set();
      const slotsToCreate = [];

      existingSlots.forEach(slot => {
        // Ignorar posibles slots vacíos o corruptos
        if (!slot.startTime || !slot.endTime) return;
        
        // Usar la fecha si existe (soporte para multi-día) o una cadena vacía
        const dateKey = slot.date || "none";
        const key = `${dateKey}_${slot.startTime}_${slot.endTime}`;
        
        if (!uniqueTimes.has(key)) {
          uniqueTimes.add(key);
          slotsToCreate.push({
            date: slot.date, // Puede ser undefined
            startTime: slot.startTime,
            endTime: slot.endTime,
          });
        }
      });

      // Crear la nueva mesa para cada horario único encontrado
      const newTableSlots = slotsToCreate.map((t) => {
        const slotData = {
          tableNumber: tableNum,
          startTime: t.startTime,
          endTime: t.endTime,
          available: true,
        };
        // Incluir la fecha solo si existe en el evento (para soporte multi-día)
        if (t.date) slotData.date = t.date;
        return slotData;
      });

      await batchCreateAgendaSlots(event.id, newTableSlots);

      setGlobalMessage(`Nueva mesa ${tableNum} añadida con éxito. Se crearon ${newTableSlots.length} slots.`);
      setAddTableModalOpened(false);
      setNewTableNumber("");

    } catch (error) {
      console.error(error);
      setGlobalMessage("Error al añadir nueva mesa.");
    } finally {
      setActionLoading(false);
    }
  };

  // Expandir la agenda: añadir nuevos slots en un rango horario sin tocar los existentes
  const expandAgendaForEvent = async () => {
    try {
      setActionLoading(true);
      const { meetingDuration, breakTime, numTables } = event.config;

      const date = expandDate;
      const startTime = expandStartTime.trim();
      const endTime = expandEndTime.trim();

      if (!date || !startTime || !endTime) {
        setGlobalMessage("Debes completar fecha, hora de inicio y hora de fin.");
        return;
      }

      const timeRegex = /^\d{2}:\d{2}$/;
      if (!timeRegex.test(startTime) || !timeRegex.test(endTime)) {
        setGlobalMessage("Formato de hora inválido. Usa HH:MM (ej: 13:00).");
        return;
      }

      const newStart = timeToMinutes(startTime);
      const newEnd = timeToMinutes(endTime);

      if (newStart >= newEnd) {
        setGlobalMessage("La hora de inicio debe ser anterior a la hora de fin.");
        return;
      }

      // Cargar slots existentes para esa fecha y detectar colisiones
      const agendaSnap = await getDocs(collection(db, "events", event.id, "agenda"));
      const existingSlots = agendaSnap.docs
        .map((d) => d.data())
        .filter((s) => s.date === date);

      const existingSet = new Set(
        existingSlots.map((s) => `${s.startTime}_${s.tableNumber}`)
      );

      const blockLength = meetingDuration + breakTime;
      const totalSlots = Math.floor((newEnd - newStart) / blockLength);

      if (totalSlots <= 0) {
        setGlobalMessage("El rango horario es demasiado corto para generar al menos un slot.");
        return;
      }

      const slotsToCreate = [];
      let skippedCount = 0;

      for (let slot = 0; slot < totalSlots; slot++) {
        const slotStart = newStart + slot * blockLength;
        const slotEnd = slotStart + meetingDuration;
        const slotStartTime = minutesToTime(slotStart);
        const slotEndTime = minutesToTime(slotEnd);

        for (let tableNumber = 1; tableNumber <= numTables; tableNumber++) {
          const key = `${slotStartTime}_${tableNumber}`;
          if (existingSet.has(key)) {
            skippedCount++;
            continue;
          }
          slotsToCreate.push({
            date,
            tableNumber,
            startTime: slotStartTime,
            endTime: slotEndTime,
            available: true,
          });
        }
      }

      await batchCreateAgendaSlots(event.id, slotsToCreate);

      const msg = skippedCount > 0
        ? `Expansión completada: ${slotsToCreate.length} slots creados, ${skippedCount} omitidos por ya existir.`
        : `Expansión completada: ${slotsToCreate.length} slots creados.`;
      setGlobalMessage(msg);
      setExpandAgendaModalOpened(false);
    } catch (error) {
      console.log(error);
      setGlobalMessage("Error al expandir la agenda.");
    } finally {
      setActionLoading(false);
    }
  };

  // Eliminar slots de agenda en un rango horario (solo los que no tienen reunión activa)
  const deleteAgendaSlotsForEvent = async () => {
    try {
      setActionLoading(true);
      const date = deleteDate;
      const startTime = deleteStartTime.trim();
      const endTime = deleteEndTime.trim();

      if (!date || !startTime || !endTime) {
        setGlobalMessage("Debes completar fecha, hora de inicio y hora de fin.");
        return;
      }

      const timeRegex = /^\d{2}:\d{2}$/;
      if (!timeRegex.test(startTime) || !timeRegex.test(endTime)) {
        setGlobalMessage("Formato de hora inválido. Usa HH:MM (ej: 13:00).");
        return;
      }

      const rangeStart = timeToMinutes(startTime);
      const rangeEnd = timeToMinutes(endTime);

      if (rangeStart >= rangeEnd) {
        setGlobalMessage("La hora de inicio debe ser anterior a la hora de fin.");
        return;
      }

      const agendaSnap = await getDocs(collection(db, "events", event.id, "agenda"));
      const slotsInRange = agendaSnap.docs.filter((d) => {
        const data = d.data();
        if (data.date !== date) return false;
        const slotMin = timeToMinutes(data.startTime);
        return slotMin >= rangeStart && slotMin < rangeEnd;
      });

      let deletedCount = 0;
      let skippedCount = 0;

      for (const slotDoc of slotsInRange) {
        const data = slotDoc.data();
        if (data.meetingId) {
          skippedCount++;
          continue;
        }
        await deleteDoc(slotDoc.ref);
        deletedCount++;
      }

      const msg = skippedCount > 0
        ? `Eliminación completada: ${deletedCount} slots borrados, ${skippedCount} omitidos por tener reunión activa.`
        : `Eliminación completada: ${deletedCount} slots borrados.`;
      setGlobalMessage(msg);
      setDeleteAgendaModalOpened(false);
    } catch (error) {
      console.log(error);
      setGlobalMessage("Error al eliminar los slots.");
    } finally {
      setActionLoading(false);
    }
  };

  // Restablecer la agenda para un evento (marcar slots existentes como disponibles)
  const resetAgendaForEvent = async () => {
    try {
      setActionLoading(true);
      const agendaSnapshot = await getDocs(
        collection(db, "events", event.id, "agenda"),
      );
      agendaSnapshot.forEach(async (docItem) => {
        await updateDoc(doc(db, "events", event.id, "agenda", docItem.id), {
          available: true,
          meetingId: null,
        });
      });
      setGlobalMessage(
        `Agenda restablecida para el evento ${event.eventName}.`,
      );
    } catch (error) {
      console.log(error);

      setGlobalMessage("Error al restablecer la agenda.");
    } finally {
      setActionLoading(false);
    }
  };

  // Borrar completamente la agenda para un evento
  const deleteAgendaForEvent = async () => {
    try {
      setActionLoading(true);
      const agendaSnapshot = await getDocs(
        collection(db, "events", event.id, "agenda"),
      );
      const meetingsSnapshot = await getDocs(
        collection(db, "events", event.id, "meetings"),
      );
      // Los locks (events/{eventId}_{userId}_{fecha}_{inicio}-{fin} en la
      // colección global "locks") no se borraban junto con las reuniones: al
      // quedar huérfanos, bloqueaban para siempre volver a agendar a esa misma
      // persona en la misma fecha/hora aunque la reunión y el slot ya no existieran.
      const locksSnapshot = await getDocs(
        query(collection(db, "locks"), where("eventId", "==", event.id)),
      );

      await batchDeleteDocs(agendaSnapshot.docs.map((d) => d.ref));
      await batchDeleteDocs(meetingsSnapshot.docs.map((d) => d.ref));
      await batchDeleteDocs(locksSnapshot.docs.map((d) => d.ref));

      setGlobalMessage(
        `Agenda borrada: ${agendaSnapshot.size} slots, ${meetingsSnapshot.size} reuniones y ${locksSnapshot.size} bloqueos eliminados para el evento ${event.eventName}.`,
      );
    } catch (error) {
      console.log(error);

      setGlobalMessage("Error al borrar la agenda.");
    } finally {
      setActionLoading(false);
    }
  };

  // Ejemplo: alternar habilitación de registros
  const toggleRegistration = async () => {
    try {
      setActionLoading(true);
      const currentStatus = event.config?.registrationEnabled ?? true;
      const newStatus = !currentStatus;
      await updateDoc(doc(db, "events", event.id), {
        status: newStatus ? "abierto" : "cerrado",
        "config.registrationEnabled": newStatus,
      });
      setGlobalMessage(
        `Evento ${newStatus ? "abierto (Registros ON)" : "cerrado (Registros OFF)"} correctamente.`,
      );
      fetchEvent();
    } catch (error) {
      console.log(error);

      setGlobalMessage("Error al actualizar el estado de registros.");
    } finally {
      setActionLoading(false);
    }
  };

  // Exportar reuniones a Excel usando xlsx
  const exportMeetingsToExcel = async () => {
    try {
      setActionLoading(true);

      const [meetingsSnap, agendaSnap, asistentesSnap, usersSnap, surveysSnap] = await Promise.all([
        getDocs(collection(db, "events", event.id, "meetings")),
        getDocs(collection(db, "events", event.id, "agenda")),
        getDocs(collection(db, "events", event.id, "asistentes")),
        getDocs(query(collection(db, "users"), where("eventId", "==", event.id))),
        getDocs(collection(db, "meetingSurveys")),
      ]);

      // meetingId -> agendaSlot
      const agendaByMeetingId = {};
      agendaSnap.forEach((d) => {
        const data = d.data();
        if (data.meetingId) agendaByMeetingId[data.meetingId] = data;
      });

      // Extraer labels de surveyConfig
      const surveyLabelsMap = {};
      const surveyConfig = event.config?.surveyConfig || {};
      const addFieldsToMap = (fields = []) => {
        fields.forEach(f => {
          if (f.name && f.label) {
            surveyLabelsMap[f.name] = f.label;
          }
        });
      };
      addFieldsToMap(surveyConfig.compradorFields);
      addFieldsToMap(surveyConfig.vendedorFields);

      // meetingId_userId -> survey string
      const surveysMap = {};
      const excludedSurveyKeys = new Set(["id", "meetingId", "userId", "otherUserId", "otherUserName", "otherUserEmpresa", "userEmpresa", "userName", "createdAt", "filledByAdmin"]);
      surveysSnap.forEach((d) => {
        const data = d.data();
        if (data.meetingId && data.userId) {
          const fields = Object.entries(data).filter(([k, v]) => !excludedSurveyKeys.has(k) && v !== "" && v != null);
          surveysMap[`${data.meetingId}_${data.userId}`] = fields.map(([k, v]) => {
            const label = surveyLabelsMap[k] || k;
            return `${label}: ${v}`;
          }).join(" | ");
        }
      });

      // userId -> asistente (info base)
      const usersMap = {};
      asistentesSnap.forEach((d) => { usersMap[d.id] = { ...d.data() }; });

      // Enriquecer con tipoAsistente desde users
      usersSnap.forEach((d) => {
        const u = d.data();
        if (usersMap[d.id]) usersMap[d.id].tipoAsistente = u.tipoAsistente || "";
        else usersMap[d.id] = { ...u };
      });

      const wsData = [
        [
          "Hora",
          "Mesa",
          "Fecha reunión",
          "Participante 1 (NIT)",
          "Participante 1 (Empresa)",
          "Participante 1 (Cédula)",
          "Participante 1 (Nombre)",
          "Participante 1 (Rol)",
          "Participante 1 (Necesidad)",
          "Participante 1 (Encuesta)",
          "Participante 2 (NIT)",
          "Participante 2 (Empresa)",
          "Participante 2 (Cédula)",
          "Participante 2 (Nombre)",
          "Participante 2 (Rol)",
          "Participante 2 (Necesidad)",
          "Participante 2 (Encuesta)",
          "Estado",
          "Realizada",
          "Fecha creación",
        ],
        ...meetingsSnap.docs.map((d) => {
          const meeting = d.data();
          const agendaSlot = agendaByMeetingId[d.id];
          const p1Id = meeting.participants?.[0];
          const p2Id = meeting.participants?.[1];
          const p1 = p1Id ? usersMap[p1Id] : null;
          const p2 = p2Id ? usersMap[p2Id] : null;

          const p1Survey = p1Id ? (surveysMap[`${d.id}_${p1Id}`] || "Sin diligenciar") : "";
          const p2Survey = p2Id ? (surveysMap[`${d.id}_${p2Id}`] || "Sin diligenciar") : "";

          let createdAt = "";
          if (meeting.createdAt?.toDate) createdAt = meeting.createdAt.toDate().toLocaleString();
          else if (typeof meeting.createdAt === "string") createdAt = meeting.createdAt;

          return [
            agendaSlot ? `${agendaSlot.startTime} - ${agendaSlot.endTime}` : (meeting.timeSlot || ""),
            agendaSlot ? agendaSlot.tableNumber : (meeting.tableAssigned || ""),
            meeting.meetingDate || "",
            p1?.companyId || "",
            p1?.empresa || "",
            p1?.cedula || "",
            p1?.nombre || "",
            p1?.tipoAsistente || "",
            p1?.necesidad || "",
            p1Survey,
            p2?.companyId || "",
            p2?.empresa || "",
            p2?.cedula || "",
            p2?.nombre || "",
            p2?.tipoAsistente || "",
            p2?.necesidad || "",
            p2Survey,
            meeting.status || "",
            meeting.completed ? "Sí" : "No",
            createdAt,
          ];
        }),
      ];

      const ws = XLSX.utils.aoa_to_sheet(wsData);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Reuniones");
      XLSX.writeFile(wb, `reuniones_${event?.eventName || event.id}.xlsx`);
    } catch (e) {
      console.error(e);
      setGlobalMessage("Error al exportar reuniones.");
    } finally {
      setActionLoading(false);
    }
  };

  // Exportar asistentes a Excel usando xlsx
  const exportToExcel = () => {
    const wsData = [
      [
        "Nombre",
        "Cédula",
        "Empresa",
        "Descripción",
        "Cargo",
        "Correo",
        "Teléfono",
        "interesPrincipal",
      ],
      ...attendees.map((a) => [
        a.nombre || "",
        a.cedula || "",
        a.empresa || "",
        a.descripcion || "",
        a.cargo || "",
        a.contacto?.correo || "",
        a.contacto?.telefono || "",
        a.interesPrincipal || "",
      ]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(wsData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Asistentes");
    XLSX.writeFile(wb, `asistentes_${event?.eventName || eventId}.xlsx`);
  };

  // Exportar toda la información de asistentes con subcolecciones a JSON
  const exportAttendeesWithSubcollectionsToJSON = async () => {
    try {
      setActionLoading(true);
      setGlobalMessage("Exportando datos completos...");

      // Obtener todos los asistentes del evento
      const usersQuery = query(
        collection(db, "users"),
        where("eventId", "==", eventId)
      );
      const usersSnap = await getDocs(usersQuery);

      const asistentes = [];
      const matches = [];

      // Para cada asistente, obtener su información y affinityScores
      for (const userDoc of usersSnap.docs) {
        const rawUserData = userDoc.data();
        
        // Omitir el campo vector
        const { vector, ...userDataWithoutVector } = rawUserData;
        
        // Agregar datos del asistente (sin subcolecciones)
        asistentes.push({
          id: userDoc.id,
          ...userDataWithoutVector,
        });

        // Obtener affinityScores del usuario para construir matches
        try {
          const affinityScoresSnap = await getDocs(
            collection(db, "users", userDoc.id, "affinityScores")
          );
          
          if (!affinityScoresSnap.empty) {
            affinityScoresSnap.docs.forEach((doc) => {
              const affinityData = doc.data();
              
              // Crear entrada de match con los IDs de los usuarios y el score
              matches.push({
                userId1: userDoc.id,
                userId2: affinityData.targetUserId || doc.id,
                affinityScore: affinityData.score || 0,
                reasons: affinityData.reasons || [],
                aiGenerated: affinityData.aiGenerated || false,
                calculatedAt: affinityData.calculatedAt?.toDate?.() || affinityData.calculatedAt || null,
              });
            });
          }
        } catch (err) {
          console.log(`No affinityScores for user ${userDoc.id}`);
        }
      }

      // Eliminar matches duplicados (ya que son simétricos)
      // Mantener solo un match por par de usuarios
      const uniqueMatches = [];
      const seenPairs = new Set();
      
      matches.forEach((match) => {
        // Crear clave única ordenada para el par
        const pairKey = [match.userId1, match.userId2].sort().join('_');
        
        if (!seenPairs.has(pairKey)) {
          seenPairs.add(pairKey);
          uniqueMatches.push(match);
        }
      });

      // Crear estructura final
      const exportData = {
        asistentes,
        matches: uniqueMatches,
        metadata: {
          eventId,
          eventName: event?.eventName || "Evento",
          totalAsistentes: asistentes.length,
          totalMatches: uniqueMatches.length,
          exportDate: new Date().toISOString(),
        },
      };

      // Crear el JSON y descargarlo
      const jsonString = JSON.stringify(exportData, null, 2);
      const blob = new Blob([jsonString], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `asistentes_matches_${event?.eventName || eventId}_${
        new Date().toISOString().split("T")[0]
      }.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setGlobalMessage(
        `Exportación completa: ${asistentes.length} asistentes, ${uniqueMatches.length} matches únicos.`
      );
    } catch (error) {
      console.error("Error exportando a JSON:", error);
      setGlobalMessage("Error al exportar datos completos.");
    } finally {
      setActionLoading(false);
    }
  };

  const fetchMeetingsCounts = async () => {
    if (!eventId) return;
    setMeetingsCountLoading(true);
    try {
      // meetings están como subcolección de events: /events/{eventId}/meetings
      const meetingsRef = collection(db, "events", eventId, "meetings");
      const meetingsSnap = await getDocs(meetingsRef);
      let aceptadas = 0,
        pendientes = 0,
        rechazadas = 0,
        canceladas = 0,
        realizadas = 0;

      meetingsSnap.forEach((doc) => {
        const data = doc.data();
        const status = (data.status || "").toLowerCase();
        if (status === "accepted") aceptadas++;
        else if (status === "rejected") rechazadas++;
        else if (status === "cancelled" || status === "canceled") canceladas++;
        else pendientes++; // pending, taken, sin estado
        if (data.completed) realizadas++;
      });

      setMeetingsCounts({ aceptadas, pendientes, rechazadas, canceladas, realizadas });
    } catch (e) {
      console.log(e);
      setMeetingsCounts({ aceptadas: 0, pendientes: 0, rechazadas: 0, canceladas: 0, realizadas: 0 });
    }
    setMeetingsCountLoading(false);
  };

  const fetchWhatsappClickStats = async () => {
    if (!eventId) return;
    setWhatsappClickStatsLoading(true);
    try {
      const snap = await getDoc(doc(db, "events", eventId, "analytics", "whatsappClicks"));
      setWhatsappClickStats(snap.exists() ? snap.data() : { total: 0 });
    } catch (e) {
      console.log(e);
      setWhatsappClickStats({ total: 0 });
    }
    setWhatsappClickStatsLoading(false);
  };

  // Buscar reuniones con usuarios inexistentes
  const checkOrphanedMeetings = async () => {
    setCheckingOrphans(true);
    try {
      // Obtener todas las reuniones del evento
      const meetingsRef = collection(db, "events", eventId, "meetings");
      const meetingsSnap = await getDocs(meetingsRef);
      
      // Obtener todos los IDs de usuarios del evento
      const usersQuery = query(collection(db, "users"), where("eventId", "==", eventId));
      const usersSnap = await getDocs(usersQuery);
      const userIds = new Set(usersSnap.docs.map(doc => doc.id));
      
      // Buscar reuniones con usuarios inexistentes
      const orphaned = [];
      meetingsSnap.forEach((doc) => {
        const meeting = doc.data();
        const receiverExists = userIds.has(meeting.receiverId);
        const requesterExists = userIds.has(meeting.requesterId);
        
        if (!receiverExists || !requesterExists) {
          orphaned.push({
            id: doc.id,
            ...meeting,
            missingReceiver: !receiverExists,
            missingRequester: !requesterExists,
          });
        }
      });
      
      setOrphanedMeetings(orphaned);
      setOrphanedMeetingsModalOpened(true);
      
      if (orphaned.length === 0) {
        setGlobalMessage("No se encontraron reuniones con usuarios inexistentes.");
      } else {
        setGlobalMessage(`Se encontraron ${orphaned.length} reuniones con usuarios inexistentes.`);
      }
    } catch (error) {
      console.error("Error checking orphaned meetings:", error);
      setGlobalMessage("Error al buscar reuniones huérfanas.");
    } finally {
      setCheckingOrphans(false);
    }
  };

  // Eliminar una reunión huérfana
  const deleteOrphanedMeeting = async (meetingId) => {
    setDeletingOrphan(meetingId);
    try {
      await deleteDoc(doc(db, "events", eventId, "meetings", meetingId));
      setOrphanedMeetings(prev => prev.filter(m => m.id !== meetingId));
      setGlobalMessage("Reunión eliminada correctamente.");
      fetchMeetingsCounts(); // Actualizar contadores
    } catch (error) {
      console.error("Error deleting orphaned meeting:", error);
      setGlobalMessage("Error al eliminar la reunión.");
    } finally {
      setDeletingOrphan(null);
    }
  };

  // Eliminar todas las reuniones huérfanas
  const deleteAllOrphanedMeetings = async () => {
    if (!window.confirm(`¿Eliminar todas las ${orphanedMeetings.length} reuniones huérfanas?`)) return;
    
    setCheckingOrphans(true);
    try {
      for (const meeting of orphanedMeetings) {
        await deleteDoc(doc(db, "events", eventId, "meetings", meeting.id));
      }
      setGlobalMessage(`${orphanedMeetings.length} reuniones eliminadas correctamente.`);
      setOrphanedMeetings([]);
      setOrphanedMeetingsModalOpened(false);
      fetchMeetingsCounts(); // Actualizar contadores
    } catch (error) {
      console.error("Error deleting all orphaned meetings:", error);
      setGlobalMessage("Error al eliminar las reuniones.");
    } finally {
      setCheckingOrphans(false);
    }
  };

  // Manejar cambio de JSON para importar reuniones
  const handleImportMeetingsJsonChange = (value) => {
    setImportMeetingsJson(value);
    setImportMeetingsError("");
    setImportMeetingsPreview([]);
    setImportMeetingsResult(null);
    if (!value.trim()) return;
    try {
      const parsed = JSON.parse(value);
      if (!Array.isArray(parsed)) {
        setImportMeetingsError("El JSON debe ser un array de reuniones.");
        return;
      }
      setImportMeetingsPreview(parsed);
    } catch {
      setImportMeetingsError("JSON inválido. Verifica el formato.");
    }
  };

  // Helper: convierte "HH:MM" a minutos
  const hmToMinutes = (hm) => {
    const [h, m] = hm.split(":").map(Number);
    return h * 60 + m;
  };

  // Helper: genera el lockId con el mismo formato del sistema
  const buildLockId = (evId, userId, dateISO, start, end) => {
    const d = String(dateISO || "").replace(/-/g, "");
    return `${evId}_${userId}_${d}_${start}-${end}`;
  };

  // Confirmar importación de reuniones desde JSON
  // const handleConfirmImportMeetings = async () => {
  //   if (!importMeetingsPreview.length) return;
  //   setImportingMeetings(true);
  //   setImportMeetingsResult(null);
  //   let created = 0;
  //   let errors = 0;
  //   const skipped = [];
  //   try {
  //     // 1. Validar usuarios existentes
  //     const usersSnap = await getDocs(
  //       query(collection(db, "users"), where("eventId", "==", eventId))
  //     );
  //     const validUserIds = new Set(usersSnap.docs.map((d) => d.id));

  //     // 2. Cargar agenda disponible del evento
  //     const agendaSnap = await getDocs(collection(db, "events", eventId, "agenda"));
  //     // Mapa: "HH:MM" -> lista de slots disponibles ordenados por mesa
  //     const agendaByTime = {};
  //     agendaSnap.docs.forEach((d) => {
  //       const s = d.data();
  //       if (s.available !== false) {
  //         const key = s.startTime;
  //         if (!agendaByTime[key]) agendaByTime[key] = [];
  //         agendaByTime[key].push({ id: d.id, ...s });
  //       }
  //     });
  //     // Ordenar cada grupo por número de mesa
  //     Object.values(agendaByTime).forEach((slots) =>
  //       slots.sort((a, b) => Number(a.tableNumber) - Number(b.tableNumber))
  //     );

  //     // Rastrear slots ya usados en esta importación para no reutilizarlos
  //     const usedSlotIds = new Set();

  //     const meetingsRef = collection(db, "events", eventId, "meetings");

  //     for (const item of importMeetingsPreview) {
  //       // Validar usuarios
  //       const compradorExists = validUserIds.has(item.comprador_id);
  //       const vendedorExists = validUserIds.has(item.vendedor_id);
  //       if (!compradorExists || !vendedorExists) {
  //         skipped.push({
  //           bloque: item.bloque,
  //           comprador_id: item.comprador_id,
  //           vendedor_id: item.vendedor_id,
  //           missingComprador: !compradorExists,
  //           missingVendedor: !vendedorExists,
  //           reason: "Usuario no encontrado",
  //         });
  //         continue;
  //       }

  //       // Parsear el bloque: "08:30-08:45" o "08:30 - 08:45"
  //       const bloqueClean = item.bloque.replace(/\s/g, "");
  //       const [startTime, endTime] = bloqueClean.split("-");

  //       // Buscar slot disponible para este horario
  //       const slotsForTime = (agendaByTime[startTime] || []).filter(
  //         (s) => !usedSlotIds.has(s.id)
  //       );

  //       if (!slotsForTime.length) {
  //         skipped.push({
  //           bloque: item.bloque,
  //           comprador_id: item.comprador_id,
  //           vendedor_id: item.vendedor_id,
  //           reason: `Sin mesa disponible para ${startTime}`,
  //         });
  //         continue;
  //       }

  //       const slot = slotsForTime[0];
  //       usedSlotIds.add(slot.id);

  //       // Fecha del slot (multi-día) o fecha del evento
  //       const meetingDate = slot.date || event.config?.eventDate || event.config?.eventDates?.[0] || "";
  //       const dateISO = String(meetingDate).replace(/-/g, "");

  //       const reqLockId = buildLockId(eventId, item.comprador_id, meetingDate, startTime, endTime || slot.endTime);
  //       const recLockId = buildLockId(eventId, item.vendedor_id, meetingDate, startTime, endTime || slot.endTime);

  //       try {
  //         const now = new Date();
  //         const meetingDocRef = await addDoc(meetingsRef, {
  //           eventId,
  //           requesterId: item.comprador_id,
  //           receiverId: item.vendedor_id,
  //           participants: [item.comprador_id, item.vendedor_id],
  //           status: "accepted",
  //           timeSlot: `${startTime} - ${endTime || slot.endTime}`,
  //           tableAssigned: String(slot.tableNumber),
  //           meetingDate,
  //           startMinutes: hmToMinutes(startTime),
  //           endMinutes: hmToMinutes(endTime || slot.endTime),
  //           slotId: slot.id,
  //           lockIds: [reqLockId, recLockId],
  //           turno: item.turno || null,
  //           comprador_nombre: item.comprador_nombre || null,
  //           comprador_empresa: item.comprador_empresa || null,
  //           vendedor_nombre: item.vendedor_nombre || null,
  //           vendedor_empresa: item.vendedor_empresa || null,
  //           afinidad: item.afinidad ?? null,
  //           ambos_colsubsidio: item.ambos_colsubsidio ?? null,
  //           createdAt: now,
  //           updatedAt: now,
  //           importedFromJson: true,
  //           isNotificated: false,
  //         });

  //         // Crear locks
  //         await setDoc(doc(db, "locks", reqLockId), {
  //           eventId,
  //           userId: item.comprador_id,
  //           meetingId: meetingDocRef.id,
  //           date: meetingDate,
  //           start: startTime,
  //           end: endTime || slot.endTime,
  //           createdAt: now,
  //         });
  //         await setDoc(doc(db, "locks", recLockId), {
  //           eventId,
  //           userId: item.vendedor_id,
  //           meetingId: meetingDocRef.id,
  //           date: meetingDate,
  //           start: startTime,
  //           end: endTime || slot.endTime,
  //           createdAt: now,
  //         });

  //         // Marcar slot como ocupado
  //         await updateDoc(doc(db, "events", eventId, "agenda", slot.id), {
  //           available: false,
  //           meetingId: meetingDocRef.id,
  //         });

  //         created++;
  //       } catch (e) {
  //         console.error("Error creando reunión:", e);
  //         errors++;
  //       }
  //     }

  //     setImportMeetingsResult({ created, errors, skipped: skipped.length, skippedDetails: skipped });
  //     fetchMeetingsCounts();
  //     if (skipped.length === 0 && errors === 0) {
  //       setGlobalMessage(`${created} reuniones importadas correctamente.`);
  //       setImportMeetingsModalOpened(false);
  //       setImportMeetingsJson("");
  //       setImportMeetingsPreview([]);
  //     }
  //   } catch (error) {
  //     console.error("Error importing meetings:", error);
  //     setImportMeetingsError("Error al importar reuniones.");
  //   } finally {
  //     setImportingMeetings(false);
  //   }
  // };

  // Notificar por WhatsApp las reuniones accepted no notificadas
  const notifyPendingMeetings = async () => {
    setNotifyRunning(true);
    setNotifyDone(false);
    setNotifyLog([]);

    try {
      const whatsappVersion = event.config?.policies?.whatsappApiVersion || "v1";
      const eventName = event.eventName || "Evento";

      const meetingsSnap = await getDocs(collection(db, "events", eventId, "meetings"));
      const pending = meetingsSnap.docs.filter((d) => {
        const m = d.data();
        return m.status === "accepted" && !m.isNotificated;
      });

      if (pending.length === 0) {
        setNotifyLog([{ nombre: "—", empresa: "—", tipo: "—", status: "skip", reason: "No hay reuniones pendientes de notificación" }]);
        setNotifyDone(true);
        setNotifyRunning(false);
        return;
      }

      const usersSnap = await getDocs(query(collection(db, "users"), where("eventId", "==", eventId)));
      const usersMap = {};
      usersSnap.docs.forEach((d) => { usersMap[d.id] = { id: d.id, ...d.data() }; });

      const sendToUser = async (user, otherUser, m, tipo, meetingId) => {
        const phone = (user?.contacto?.telefono || user?.telefono || "").replace(/[^\d]/g, "");
        if (!phone) return "skip";

        let dateStr = "";
        if (m.meetingDate) {
          const [y, mo, dy] = m.meetingDate.split("-").map(Number);
          dateStr = new Date(y, mo - 1, dy).toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
        }

        try {
          if (whatsappVersion === "v2") {
            const schedule = dateStr ? `${dateStr} - ${m.timeSlot || ""}` : m.timeSlot || "";
            const ok = await sendMeetingConfirmation({
              phone,
              eventName,
              acceptedBy: otherUser?.nombre || "El participante",
              meetingWith: otherUser?.nombre || "Participante",
              company: otherUser?.empresa || "Empresa",
              schedule,
              table: m.tableAssigned || "N/A",
              counterpartPhone: otherUser?.telefono || otherUser?.contacto?.telefono || "",
              counterpartEmail: otherUser?.correo || "",
              meetingDate: m.meetingDate,
              tracking: { eventId, userId: user?.id, meetingId },
            });
            return ok ? "ok" : "fail";
          } else {
            const dateLine = dateStr ? `📅 *Día:* ${dateStr}\n` : "";
            const message =
              `🤝 *¡Reunión confirmada!*\n\n` +
              `📌 *Evento:* ${eventName}\n` +
              `👤 *Con:* ${otherUser?.nombre || ""}\n` +
              `🏢 *Empresa:* ${otherUser?.empresa || ""}\n` +
              dateLine +
              `🕐 *Horario:* ${m.timeSlot || ""}\n` +
              `🪑 *Mesa:* ${m.tableAssigned || ""}\n\n` +
              `¡Te esperamos!`;
            const ok = await sendWhatsAppMessage({ apiVersion: "v1", phone, message });
            return ok ? "ok" : "fail";
          }
        } catch { return "fail"; }
      };

      const log = [];

      for (const meetingDoc of pending) {
        const m = meetingDoc.data();
        const requester = usersMap[m.requesterId]; // comprador
        const receiver = usersMap[m.receiverId];   // vendedor

        let reqResult = "skip";
        let recResult = "skip";

        if (notifyTarget === "compradores" || notifyTarget === "ambos") {
          reqResult = await sendToUser(requester, receiver, m, "comprador", meetingDoc.id);
          log.push({
            meetingId: meetingDoc.id,
            nombre: requester?.nombre || m.requesterId,
            empresa: requester?.empresa || "—",
            tipo: "Comprador",
            timeSlot: m.timeSlot,
            status: reqResult,
          });
          setNotifyLog([...log]);
        }

        if (notifyTarget === "vendedores" || notifyTarget === "ambos") {
          recResult = await sendToUser(receiver, requester, m, "vendedor", meetingDoc.id);
          log.push({
            meetingId: meetingDoc.id,
            nombre: receiver?.nombre || m.receiverId,
            empresa: receiver?.empresa || "—",
            tipo: "Vendedor",
            timeSlot: m.timeSlot,
            status: recResult,
          });
          setNotifyLog([...log]);
        }

        // Marcar como notificado si los envíos relevantes fueron ok o skip (sin teléfono)
        const reqDone = notifyTarget === "vendedores" || reqResult === "ok" || reqResult === "skip";
        const recDone = notifyTarget === "compradores" || recResult === "ok" || recResult === "skip";
        if (reqDone && recDone) {
          await updateDoc(doc(db, "events", eventId, "meetings", meetingDoc.id), { isNotificated: true });
        }
      }

      setNotifyDone(true);
    } catch (error) {
      console.error("Error notifying meetings:", error);
    } finally {
      setNotifyRunning(false);
    }
  };

  if (!event) {
    return (
      <Center mt="lg">
        <Loader size="lg" />
      </Center>
    );
  }

  return (
    <Container fluid>
      {/* Header */}
      <Group justify="space-between" mt="md" mb="sm" wrap="wrap">
        <Stack gap={2}>
          <Group gap="xs" align="center">
            <Title order={2}>Administrar Evento</Title>
            <Badge variant="light" color="gray">
              ID: {event.id}
            </Badge>
            <Badge
              variant="filled"
              color={(event.config?.registrationEnabled ?? true) ? "teal" : "red"}
            >
              {(event.config?.registrationEnabled ?? true)
                ? "Evento Abierto"
                : "Evento Cerrado"}
            </Badge>
          </Group>

          <Text size="sm" c="dimmed">
            Gestiona agenda, reuniones, asistentes, configuración y
            exportaciones desde un solo lugar.
          </Text>
        </Stack>

        <Group gap="xs">
          <Button component={Link} to="/admin" variant="light">
            Volver al Panel
          </Button>
          <Button component={Link} to={`/event/${event.id}`} variant="default">
            Ir a la landing
          </Button>
          <EventLandingQrModal eventId={event.id} />
          <Button component={Link} to={`/matrix/${event.id}`} variant="default">
            Ver Matriz
          </Button>
          <Button component={Link} to={`/admin/event/${event.id}/checkin`} variant="default">
            Check-In
          </Button>
          <Button component={Link} to={`/admin/event/${event.id}/event-survey`} variant="default">
            Encuesta evento
          </Button>
          <Button component={Link} to={`/admin/event/${event.id}/whatsapp`} variant="default">
            Tracking WhatsApp
          </Button>
          <Button component={Link} to={`/admin/event/${event.id}/conteo-reuniones`} variant="default">
            Conteo de reuniones
          </Button>
          <Button component={Link} to={`/admin/event/${event.id}/encuestas-asistente`} variant="default">
            Encuestas por asistente
          </Button>
          <Button component={Link} to={`/admin/event/${event.id}/spotlight`} variant="filled" color="red">
            Destacado en vivo
          </Button>
          <Button component={Link} to={`/admin/event/${event.id}/optimize-agenda`} variant="filled" color="orange">
            Optimizar Agenda
          </Button>
          {event?.config?.policies?.raffleEnabled && (
            <Button component={Link} to={`/admin/event/${event.id}/raffle`} variant="filled" color="grape">
              Sorteo
            </Button>
          )}
        </Group>
      </Group>

      {globalMessage && (
        <Alert
          mt="md"
          title="Aviso"
          color="green"
          withCloseButton
          onClose={() => setGlobalMessage("")}
        >
          {globalMessage}
        </Alert>
      )}

      {/* Evento + acciones principales */}
      <Card withBorder shadow="sm" radius="md" p="lg" mt="md">
        <Group align="flex-start" justify="space-between" wrap="wrap">
          <Group align="flex-start" wrap="nowrap">
            {event.eventImage ? (
              <Image
                src={event.eventImage}
                alt={event.eventName}
                w={220}
                h={130}
                radius="md"
                fit="cover"
              />
            ) : (
              <Card withBorder radius="md" w={220} h={130} p="md">
                <Text c="dimmed" size="sm">
                  Sin imagen
                </Text>
              </Card>
            )}

            <Stack gap={6}>
              <Title order={3}>{event.eventName}</Title>
              <Text size="sm" c="dimmed">
                Administra configuración, agenda, reuniones y asistentes.
              </Text>

              <Group gap="xs" mt={4}>
                <Badge variant="light">Asistentes</Badge>
                <Badge variant="light">Empresas</Badge>
                <Badge variant="light">Matches IA</Badge>
              </Group>
            </Stack>
          </Group>

          {/* Acciones principales (las más usadas) */}
          <Group gap="xs" justify="flex-end">
            <Button
              onClick={() => setEditConfigModalOpened(true)}
              loading={actionLoading}
              disabled={actionLoading}
            >
              Editar Configuración
            </Button>

            <Button
              onClick={() => setMeetingsModalOpened(true)}
              loading={actionLoading}
              disabled={actionLoading}
              variant="light"
            >
              Ver Reuniones
            </Button>

            <Button
              onClick={toggleRegistration}
              loading={actionLoading}
              disabled={actionLoading}
              color={(event.config?.registrationEnabled ?? true) ? "red" : "teal"}
              variant="light"
            >
              {(event.config?.registrationEnabled ?? true)
                ? "Cerrar Evento"
                : "Abrir Evento"}
            </Button>
          </Group>
        </Group>
      </Card>

      {/* Resumen de Asistentes */}
      <Card withBorder shadow="sm" radius="md" p="lg" mt="md">
        <Group justify="space-between" mb="xs" wrap="wrap">
          <Title order={5}>Resumen de Asistentes</Title>
        </Group>

        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
          <Card withBorder radius="md" p="md">
            <Text c="dimmed" size="sm">
              Total Asistentes
            </Text>
            <Title order={3}>{attendees.length}</Title>
          </Card>

          <Card withBorder radius="md" p="md">
            <Text c="dimmed" size="sm">
              Vendedores
            </Text>
            <Title order={3}>
              {attendees.filter((a) => isVendedor(a.tipoAsistente)).length}
            </Title>
          </Card>

          <Card withBorder radius="md" p="md">
            <Text c="dimmed" size="sm">
              Compradores
            </Text>
            <Title order={3}>
              {attendees.filter((a) => isComprador(a.tipoAsistente)).length}
            </Title>
          </Card>
        </SimpleGrid>
      </Card>

      {/* Resumen de Reuniones */}
      <Card withBorder shadow="sm" radius="md" p="lg" mt="md">
        <Group justify="space-between" mb="xs" wrap="wrap">
          <Title order={5}>Resumen de Reuniones</Title>
          <Button
            size="xs"
            variant="subtle"
            onClick={() => setMeetingsModalOpened(true)}
            loading={actionLoading}
            disabled={actionLoading}
          >
            Ver detalle
          </Button>
        </Group>

        {meetingsCountLoading ? (
          <Loader size="sm" />
        ) : (
          <SimpleGrid cols={{ base: 2, sm: 5 }} spacing="md">
            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Aceptadas
              </Text>
              <Title order={3}>{meetingsCounts.aceptadas}</Title>
            </Card>

            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Pendientes
              </Text>
              <Title order={3}>{meetingsCounts.pendientes}</Title>
            </Card>

            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Rechazadas
              </Text>
              <Title order={3}>{meetingsCounts.rechazadas}</Title>
            </Card>

            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Canceladas
              </Text>
              <Title order={3}>{meetingsCounts.canceladas}</Title>
            </Card>

            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Realizadas
              </Text>
              <Title order={3}>{meetingsCounts.realizadas}</Title>
            </Card>
          </SimpleGrid>
        )}
      </Card>

      <Card withBorder shadow="sm" radius="md" p="lg" mt="md">
        <Group justify="space-between" mb="xs" wrap="wrap">
          <Title order={5}>Clics en botón de WhatsApp</Title>
          <Button
            size="xs"
            variant="subtle"
            onClick={fetchWhatsappClickStats}
            loading={whatsappClickStatsLoading}
          >
            Actualizar
          </Button>
        </Group>

        {whatsappClickStatsLoading ? (
          <Loader size="sm" />
        ) : (
          <SimpleGrid cols={{ base: 2, sm: 5 }} spacing="md">
            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Total
              </Text>
              <Title order={3}>{whatsappClickStats?.total || 0}</Title>
            </Card>
            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Agenda
              </Text>
              <Title order={3}>{whatsappClickStats?.calendar_tab || 0}</Title>
            </Card>
            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Mis reuniones
              </Text>
              <Title order={3}>{whatsappClickStats?.meetings_tab || 0}</Title>
            </Card>
            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Solicitudes recibidas
              </Text>
              <Title order={3}>{whatsappClickStats?.meeting_requester || 0}</Title>
            </Card>
            <Card withBorder radius="md" p="md">
              <Text c="dimmed" size="sm">
                Solicitudes pendientes
              </Text>
              <Title order={3}>{whatsappClickStats?.pending_requests_section || 0}</Title>
            </Card>
          </SimpleGrid>
        )}
      </Card>

      {/* Centro de acciones */}
      <Card withBorder shadow="sm" radius="md" p="lg" mt="md">
        <Tabs defaultValue="operacion" keepMounted={false}>
          <Tabs.List>
            <Tabs.Tab value="operacion">Operación</Tabs.Tab>
            <Tabs.Tab value="wacampaigns">Campañas WhatsApp</Tabs.Tab>
            <Tabs.Tab value="config">Configuración</Tabs.Tab>
            <Tabs.Tab value="importexport">Import / Export</Tabs.Tab>
            <Tabs.Tab value="peligro" color="red">
              Peligro
            </Tabs.Tab>
          </Tabs.List>

          <Tabs.Panel value="operacion" pt="md">
            <Group gap="xs" wrap="wrap">
              <Button
                onClick={() => setManualMeetingModalOpened(true)}
                loading={actionLoading}
                disabled={actionLoading}
                variant="default"
              >
                Agendar Reunión Manual
              </Button>

              <Button
                onClick={() => setExternalMeetingModalOpened(true)}
                variant="default"
                color="teal"
              >
                Registrar Reunión Externa
              </Button>

              <Button
                onClick={() => setWaRemindersModalOpened(true)}
                variant="light"
                color="green"
              >
                Recordatorios WhatsApp
              </Button>

              <Button
                onClick={async () => {
                  if (!window.confirm("¿Regenerar vectores para todos los usuarios del evento? Esto puede tardar varios minutos.")) return;
                  setActionLoading(true);
                  try {
                    const response = await fetch("https://regeneratevectorsforevent-6eaymlz5eq-uc.a.run.app", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ eventId: event.id }),
                    });
                    const data = await response.json();
                    if (response.ok) {
                      setGlobalMessage(`Vectores regenerados: ${data.vectorsRegenerated || 0} usuarios, ${data.affinityScoresUpdated || 0} afinidades, ${data.matchesCreated || 0} matches`);
                    } else {
                      setGlobalMessage(`Error: ${data.error || "No se pudieron regenerar los vectores"}`);
                    }
                  } catch (error) {
                    console.error("Error regenerating vectors:", error);
                    setGlobalMessage("Error al regenerar vectores del evento");
                  } finally {
                    setActionLoading(false);
                  }
                }}
                loading={actionLoading}
                disabled={actionLoading}
                color="blue"
                variant="light"
              >
                Regenerar Vectores Evento
              </Button>

              <Button
                onClick={checkOrphanedMeetings}
                loading={checkingOrphans}
                disabled={checkingOrphans || actionLoading}
                color="orange"
                variant="light"
              >
                Buscar Reuniones Huérfanas
              </Button>

              {/* <Button
                onClick={() => {
                  setImportMeetingsJson("");
                  setImportMeetingsPreview([]);
                  setImportMeetingsError("");
                  setImportMeetingsResult(null);
                  setImportMeetingsModalOpened(true);
                }}
                color="violet"
                variant="light"
              >
                Importar Reuniones JSON
              </Button> */}

              <Button
                onClick={() => {
                  setNotifyLog([]);
                  setNotifyDone(false);
                  setNotifyTarget("ambos");
                  setNotifyModalOpened(true);
                }}
                loading={notifyingMeetings}
                disabled={notifyingMeetings || actionLoading}
                color="green"
                variant="light"
              >
                Notificar Reuniones por WhatsApp
              </Button>

              <Button
                onClick={async () => {
                  const current = event.config?.policies?.meetingConfirmationEnabled ?? false;
                  try {
                    await setDoc(
                      doc(db, "events", event.id),
                      { config: { policies: { meetingConfirmationEnabled: !current } } },
                      { merge: true }
                    );
                    setEvent((prev) => ({
                      ...prev,
                      config: {
                        ...prev.config,
                        policies: { ...prev.config?.policies, meetingConfirmationEnabled: !current },
                      },
                    }));
                    setGlobalMessage(`Confirmación de reuniones ${!current ? "activada" : "desactivada"}.`);
                  } catch (e) {
                    setGlobalMessage("Error al cambiar la política.");
                  }
                }}
                color={event.config?.policies?.meetingConfirmationEnabled ? "red" : "teal"}
                variant="light"
              >
                {event.config?.policies?.meetingConfirmationEnabled
                  ? "Desactivar Confirmación de Reuniones"
                  : "Activar Confirmación de Reuniones"}
              </Button>
            </Group>
          </Tabs.Panel>

          <Tabs.Panel value="wacampaigns" pt="md">
            <WaCampaignsTab event={event} />
          </Tabs.Panel>

          <Tabs.Panel value="config" pt="md">
            <Stack gap="md">
              <div>
                <Text size="sm" fw={600} mb="xs">Configuración del evento</Text>
                <Group gap="xs" wrap="wrap">
                  <Button
                    onClick={() => setEditConfigModalOpened(true)}
                    loading={actionLoading}
                    disabled={actionLoading}
                  >
                    Editar Configuración
                  </Button>
                </Group>
              </div>

              <div>
                <Text size="sm" fw={600} mb="xs">Gestión de agenda</Text>
                <Group gap="xs" wrap="wrap">
                  <Button
                    onClick={generateAgendaForEvent}
                    loading={actionLoading}
                    disabled={actionLoading}
                  >
                    Generar Agenda
                  </Button>

                  <Button
                    onClick={() => {
                      const dates = event.config?.eventDates || (event.config?.eventDate ? [event.config.eventDate] : []);
                      setExpandDate(dates[0] || null);
                      setExpandStartTime("");
                      setExpandEndTime("");
                      setExpandAgendaModalOpened(true);
                    }}
                    loading={actionLoading}
                    disabled={actionLoading}
                    color="teal"
                    variant="light"
                  >
                    Expandir Agenda
                  </Button>

                  <Button
                    component={Link}
                    to={`/admin/event/${event.id}/agenda`}
                    loading={actionLoading}
                    disabled={actionLoading}
                    variant="light"
                  >
                    Ver Agenda
                  </Button>

                  <Button
                    component={Link}
                    to={`/admin/event/${event.id}/agenda`}
                    disabled={actionLoading}
                    color="grape"
                    variant="light"
                  >
                    Ajustar jornada y mesas
                  </Button>
                </Group>
              </div>
            </Stack>
          </Tabs.Panel>

          <Tabs.Panel value="importexport" pt="md">
            <Group gap="xs" wrap="wrap">
              <Button
                component={Link}
                to={`/admin/event/${event.id}/optimize-agenda`}
                color="orange"
                variant="filled"
              >
                Optimización CP-SAT
              </Button>

              <Button
                component={Link}
                to={`/admin/event/${event.id}/import-meetings`}
                loading={actionLoading}
                disabled={actionLoading}
                color="violet"
                variant="light"
              >
                Importar reuniones desde Excel
              </Button>

              <Button
                color="teal"
                onClick={exportMeetingsToExcel}
                loading={actionLoading}
                disabled={actionLoading}
                variant="light"
              >
                Exportar reuniones a Excel
              </Button>

              <Button
                onClick={exportToExcel}
                loading={actionLoading}
                disabled={actionLoading}
                variant="default"
              >
                Exportar asistentes a Excel
              </Button>

              <Button
                onClick={exportAttendeesWithSubcollectionsToJSON}
                loading={actionLoading}
                disabled={actionLoading}
                variant="outline"
                color="blue"
              >
                Exportar asistentes completo (JSON)
              </Button>
            </Group>
          </Tabs.Panel>

          <Tabs.Panel value="peligro" pt="md">
            <Alert
              color="red"
              title="Acciones irreversibles o críticas"
              mb="md"
            >
              Estas acciones pueden eliminar o reiniciar información. Úsalas con
              cuidado.
            </Alert>

            <Group gap="xs" wrap="wrap">
              <Button
                color="orange"
                onClick={resetAgendaForEvent}
                loading={actionLoading}
                disabled={actionLoading}
                variant="light"
              >
                Restablecer Agenda
              </Button>

              <Button
                color="red"
                onClick={deleteAgendaForEvent}
                loading={actionLoading}
                disabled={actionLoading}
                variant="light"
              >
                Borrar Agenda
              </Button>
            </Group>
          </Tabs.Panel>
        </Tabs>
      </Card>

      {/* Tu lista de asistentes queda igual */}
      <AttendeesList
        event={event}
        setGlobalMessage={setGlobalMessage}
        exportToExcel={exportToExcel}
      />

      {/* Modales */}
      <EditEventConfigModal
        opened={editConfigModalOpened}
        onClose={() => setEditConfigModalOpened(false)}
        event={event}
        refreshEvents={fetchEvent}
        setGlobalMessage={setGlobalMessage}
      />
      <ManualMeetingModal
        opened={manualMeetingModalOpened}
        onClose={() => setManualMeetingModalOpened(false)}
        event={event}
        setGlobalMessage={setGlobalMessage}
      />

      <ExternalMeetingModal
        opened={externalMeetingModalOpened}
        onClose={() => setExternalMeetingModalOpened(false)}
        event={event}
        setGlobalMessage={setGlobalMessage}
      />
      <MeetingsListModal
        opened={meetingsModalOpened}
        onClose={() => setMeetingsModalOpened(false)}
        event={event}
        setGlobalMessage={setGlobalMessage}
      />

      {/* Modal para expandir agenda */}
      <Modal
        opened={expandAgendaModalOpened}
        onClose={() => setExpandAgendaModalOpened(false)}
        title="Expandir agenda"
        centered
      >
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            Agrega nuevos bloques de reunión a la agenda existente sin borrarla.
            Se usará la misma duración de reunión ({event?.config?.meetingDuration} min)
            y pausa ({event?.config?.breakTime} min) configuradas en el evento.
          </Text>

          {(() => {
            const dates = event?.config?.eventDates || (event?.config?.eventDate ? [event.config.eventDate] : []);
            if (dates.length > 1) {
              return (
                <Select
                  label="Día"
                  data={dates.map((d) => ({ value: d, label: d }))}
                  value={expandDate}
                  onChange={setExpandDate}
                  required
                />
              );
            }
            return (
              <Text size="sm">
                Fecha: <strong>{dates[0] || "—"}</strong>
              </Text>
            );
          })()}

          <Group grow>
            <TextInput
              label="Hora de inicio"
              placeholder="13:00"
              value={expandStartTime}
              onChange={(e) => setExpandStartTime(e.currentTarget.value)}
              required
            />
            <TextInput
              label="Hora de fin"
              placeholder="15:00"
              value={expandEndTime}
              onChange={(e) => setExpandEndTime(e.currentTarget.value)}
              required
            />
          </Group>

          {expandStartTime && expandEndTime && (() => {
            const timeRegex = /^\d{2}:\d{2}$/;
            if (!timeRegex.test(expandStartTime) || !timeRegex.test(expandEndTime)) return null;
            const [sh, sm] = expandStartTime.split(":").map(Number);
            const [eh, em] = expandEndTime.split(":").map(Number);
            const startMin = sh * 60 + sm;
            const endMin = eh * 60 + em;
            const blockLen = (event?.config?.meetingDuration || 0) + (event?.config?.breakTime || 0);
            const slots = blockLen > 0 ? Math.floor((endMin - startMin) / blockLen) : 0;
            const tables = event?.config?.numTables || 0;
            if (slots <= 0) return (
              <Alert color="orange">El rango es demasiado corto para generar slots.</Alert>
            );
            return (
              <Alert color="teal" variant="light">
                Se generarán <strong>{slots}</strong> horario(s) ×{" "}
                <strong>{tables}</strong> mesa(s) ={" "}
                <strong>{slots * tables}</strong> slots nuevos.
              </Alert>
            );
          })()}

          <Group justify="flex-end">
            <Button variant="default" onClick={() => setExpandAgendaModalOpened(false)}>
              Cancelar
            </Button>
            <Button
              color="teal"
              loading={actionLoading}
              onClick={expandAgendaForEvent}
            >
              Expandir
            </Button>
          </Group>
        </Stack>
      </Modal>

      {/* Modal para eliminar horario de agenda */}
      <Modal
        opened={deleteAgendaModalOpened}
        onClose={() => setDeleteAgendaModalOpened(false)}
        title="Eliminar horario de agenda"
        centered
      >
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            Elimina los slots de un rango horario. Los slots que tengan una reunión activa no serán borrados.
          </Text>

          {(() => {
            const dates = event?.config?.eventDates || (event?.config?.eventDate ? [event.config.eventDate] : []);
            if (dates.length > 1) {
              return (
                <Select
                  label="Día"
                  data={dates.map((d) => ({ value: d, label: d }))}
                  value={deleteDate}
                  onChange={setDeleteDate}
                  required
                />
              );
            }
            return (
              <Text size="sm">
                Fecha: <strong>{dates[0] || "—"}</strong>
              </Text>
            );
          })()}

          <Group grow>
            <TextInput
              label="Hora de inicio"
              placeholder="13:00"
              value={deleteStartTime}
              onChange={(e) => setDeleteStartTime(e.currentTarget.value)}
              required
            />
            <TextInput
              label="Hora de fin"
              placeholder="15:00"
              value={deleteEndTime}
              onChange={(e) => setDeleteEndTime(e.currentTarget.value)}
              required
            />
          </Group>

          {deleteStartTime && deleteEndTime && (() => {
            const timeRegex = /^\d{2}:\d{2}$/;
            if (!timeRegex.test(deleteStartTime) || !timeRegex.test(deleteEndTime)) return null;
            const startMin = timeToMinutes(deleteStartTime);
            const endMin = timeToMinutes(deleteEndTime);
            if (startMin >= endMin) return (
              <Alert color="orange">La hora de inicio debe ser anterior a la hora de fin.</Alert>
            );
            return (
              <Alert color="red" variant="light">
                Se eliminarán todos los slots sin reunión entre <strong>{deleteStartTime}</strong> y <strong>{deleteEndTime}</strong>. Esta acción no se puede deshacer.
              </Alert>
            );
          })()}

          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDeleteAgendaModalOpened(false)}>
              Cancelar
            </Button>
            <Button
              color="red"
              loading={actionLoading}
              onClick={deleteAgendaSlotsForEvent}
            >
              Eliminar slots
            </Button>
          </Group>
        </Stack>
      </Modal>

      {/* Modal para añadir nueva mesa */}
      <Modal
        opened={addTableModalOpened}
        onClose={() => setAddTableModalOpened(false)}
        title="Añadir nueva mesa a la agenda"
        centered
      >
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            Esta función copiará todos los horarios existentes en la agenda actual y creará slots nuevos idénticos pero asignados a la mesa que elijas. Así podrás incrementar tu capacidad sin afectar la agenda ya generada.
          </Text>
          <NumberInput
            label="Número de la nueva mesa"
            placeholder="Ej. 15"
            value={newTableNumber === "" ? "" : Number(newTableNumber)}
            onChange={(val) => setNewTableNumber(val === "" ? "" : String(val))}
            min={1}
            required
            data-autofocus
          />
          <Group justify="flex-end" mt="md">
            <Button variant="default" onClick={() => setAddTableModalOpened(false)}>
              Cancelar
            </Button>
            <Button
              color="grape"
              onClick={handleAddNewTable}
              loading={actionLoading}
              disabled={newTableNumber === ""}
            >
              Crear Mesa
            </Button>
          </Group>
        </Stack>
      </Modal>

      {/* Modal de reuniones huérfanas */}
      <Modal
        opened={orphanedMeetingsModalOpened}
        onClose={() => setOrphanedMeetingsModalOpened(false)}
        title="Reuniones con Usuarios Inexistentes"
        size="xl"
        centered
      >
        <Stack gap="md">
          {orphanedMeetings.length === 0 ? (
            <Text c="dimmed">No se encontraron reuniones con usuarios inexistentes.</Text>
          ) : (
            <>
              <Group justify="space-between">
                <Stack gap={4}>
                  <Text size="sm">
                    Se encontraron <strong>{orphanedMeetings.length}</strong> reuniones con usuarios que ya no existen.
                  </Text>
                  <Text size="sm" c="dimmed">
                    IDs únicos inexistentes: <strong>
                      {(() => {
                        const missingIds = new Set();
                        orphanedMeetings.forEach(m => {
                          if (m.missingRequester) missingIds.add(m.requesterId);
                          if (m.missingReceiver) missingIds.add(m.receiverId);
                        });
                        return missingIds.size;
                      })()}
                    </strong>
                  </Text>
                </Stack>
                <Button
                  color="red"
                  size="sm"
                  onClick={deleteAllOrphanedMeetings}
                  loading={checkingOrphans}
                >
                  Eliminar Todas
                </Button>
              </Group>

              <Table.ScrollContainer minWidth={500}>
                <Table striped highlightOnHover>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>ID Reunión</Table.Th>
                      <Table.Th>Solicitante</Table.Th>
                      <Table.Th>Receptor</Table.Th>
                      <Table.Th>Estado</Table.Th>
                      <Table.Th>Problema</Table.Th>
                      <Table.Th>Acciones</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {orphanedMeetings.map((meeting) => (
                      <Table.Tr key={meeting.id}>
                        <Table.Td>
                          <Text size="xs" style={{ fontFamily: 'monospace' }}>
                            {meeting.id.substring(0, 8)}...
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          <Text size="xs" style={{ fontFamily: 'monospace' }}>
                            {meeting.requesterId}
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          <Text size="xs" style={{ fontFamily: 'monospace' }}>
                            {meeting.receiverId}
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          <Badge
                            color={
                              meeting.status === "accepted"
                                ? "green"
                                : meeting.status === "rejected"
                                  ? "red"
                                  : "yellow"
                            }
                            size="sm"
                          >
                            {meeting.status}
                          </Badge>
                        </Table.Td>
                        <Table.Td>
                          <Stack gap={4}>
                            {meeting.missingRequester && (
                              <Badge color="red" size="xs" variant="light">
                                Solicitante no existe
                              </Badge>
                            )}
                            {meeting.missingReceiver && (
                              <Badge color="red" size="xs" variant="light">
                                Receptor no existe
                              </Badge>
                            )}
                          </Stack>
                        </Table.Td>
                        <Table.Td>
                          <Button
                            size="xs"
                            color="red"
                            variant="light"
                            onClick={() => deleteOrphanedMeeting(meeting.id)}
                            loading={deletingOrphan === meeting.id}
                            disabled={deletingOrphan !== null}
                          >
                            Eliminar
                          </Button>
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </>
          )}
        </Stack>
      </Modal>

      {/* Modal de notificaciones WhatsApp */}
      <Modal
        opened={notifyModalOpened}
        onClose={() => { if (!notifyRunning) setNotifyModalOpened(false); }}
        title="Notificar Reuniones por WhatsApp"
        size="xl"
        centered
      >
        <Stack gap="md">
          {!notifyRunning && !notifyDone && (
            <>
              <Text size="sm">Selecciona a quiénes enviar las notificaciones de reuniones aceptadas sin notificar:</Text>
              <SegmentedControl
                value={notifyTarget}
                onChange={setNotifyTarget}
                data={[
                  { label: "Compradores", value: "compradores" },
                  { label: "Vendedores", value: "vendedores" },
                  { label: "Ambos", value: "ambos" },
                ]}
              />
              <Group justify="flex-end">
                <Button variant="default" onClick={() => setNotifyModalOpened(false)}>Cancelar</Button>
                <Button color="green" onClick={notifyPendingMeetings}>Iniciar envío</Button>
              </Group>
            </>
          )}

          {(notifyRunning || notifyLog.length > 0) && (
            <>
              {notifyRunning && (
                <Group gap="xs">
                  <Loader size="xs" />
                  <Text size="sm" c="dimmed">Enviando notificaciones...</Text>
                </Group>
              )}

              <ScrollArea h={320} offsetScrollbars>
                <Table striped highlightOnHover fz="xs">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Nombre</Table.Th>
                      <Table.Th>Empresa</Table.Th>
                      <Table.Th>Tipo</Table.Th>
                      <Table.Th>Horario</Table.Th>
                      <Table.Th>Estado</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {notifyLog.map((entry, i) => (
                      <Table.Tr key={i}>
                        <Table.Td>{entry.nombre}</Table.Td>
                        <Table.Td>{entry.empresa}</Table.Td>
                        <Table.Td>
                          <Badge size="xs" color={entry.tipo === "Comprador" ? "blue" : "teal"} variant="light">
                            {entry.tipo}
                          </Badge>
                        </Table.Td>
                        <Table.Td>{entry.timeSlot || "—"}</Table.Td>
                        <Table.Td>
                          <Badge
                            size="xs"
                            color={entry.status === "ok" ? "green" : entry.status === "skip" ? "gray" : "red"}
                            variant="filled"
                          >
                            {entry.status === "ok" ? "✓ Enviado" : entry.status === "skip" ? "Sin teléfono" : "✗ Falló"}
                          </Badge>
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </ScrollArea>

              {notifyDone && (() => {
                const ok = notifyLog.filter(e => e.status === "ok").length;
                const fail = notifyLog.filter(e => e.status === "fail").length;
                const skip = notifyLog.filter(e => e.status === "skip").length;
                return (
                  <Alert color={fail > 0 ? "orange" : "green"} title="Resumen">
                    <Group gap="lg">
                      <Text size="sm">✓ Enviados: <strong>{ok}</strong></Text>
                      <Text size="sm">✗ Fallidos: <strong>{fail}</strong></Text>
                      <Text size="sm">— Sin teléfono: <strong>{skip}</strong></Text>
                      <Text size="sm">Total: <strong>{notifyLog.length}</strong></Text>
                    </Group>
                  </Alert>
                );
              })()}

              {notifyDone && (
                <Group justify="flex-end">
                  <Button onClick={() => setNotifyModalOpened(false)}>Cerrar</Button>
                </Group>
              )}
            </>
          )}
        </Stack>
      </Modal>

      {/* Modal de recordatorios WhatsApp */}
      <SendWaRemindersModal
        opened={waRemindersModalOpened}
        onClose={() => setWaRemindersModalOpened(false)}
        event={event}
      />

    </Container>
  );
};
export default EventAdmin;
