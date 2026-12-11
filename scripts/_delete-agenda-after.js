// Elimina los slots de la agenda que terminan después de una hora de corte (por defecto 12:00),
// p. ej. para dejar solo la jornada de la mañana. Solo borra slots LIBRES (sin meetingId):
// los que tienen reunión se listan y NO se tocan. Con --update-config también recorta
// config.dailyConfig[fecha].endTime (y breakBlocks posteriores) a la hora de corte, para que
// la configuración del evento coincida con la agenda.
//   node _delete-agenda-after.js <eventId> [HH:MM] [--dates 2026-10-14,2026-10-15]                   # dry-run
//   node _delete-agenda-after.js <eventId> [HH:MM] [--dates ...] [--update-config] --apply
// Antes de escribir guarda los slots borrados (y la config) en _delete-agenda-after-backup-*.json.
const fs = require("fs");
const admin = require("firebase-admin");
admin.initializeApp({ credential: admin.credential.cert(require("./serviceAccountKey.json")) });
const db = admin.firestore();
const args = process.argv.slice(2);
const E = args[0];
const cut = /^\d\d:\d\d$/.test(args[1] || "") ? args[1] : "12:00";
const apply = args.includes("--apply");
const updateConfig = args.includes("--update-config");
const datesArg = args.includes("--dates") ? args[args.indexOf("--dates") + 1].split(",") : null;
const toM = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
(async () => {
  if (!E) return console.log("Uso: node _delete-agenda-after.js <eventId> [HH:MM] [--dates a,b] [--update-config] [--apply]");
  const cutM = toM(cut);
  const ref = db.collection("events").doc(E);
  const ev = (await ref.get()).data();
  if (!ev) return console.log("Evento no encontrado:", E);
  const snap = await ref.collection("agenda").get();
  const after = snap.docs.filter((d) => { const s = d.data(); return (!datesArg || datesArg.includes(s.date)) && toM(s.endTime) > cutM; });
  const del = after.filter((d) => !d.data().meetingId);
  const busy = after.filter((d) => d.data().meetingId);
  const straddle = after.filter((d) => toM(d.data().startTime) < cutM);

  const summary = {};
  after.forEach((d) => { const s = d.data(); const k = `${s.date} ${s.startTime}-${s.endTime}`; summary[k] ||= { total: 0, aBorrar: 0, conReunion: 0 };
    summary[k].total++; s.meetingId ? summary[k].conReunion++ : summary[k].aBorrar++; });
  console.log(`Evento: ${ev.eventName || ev.name || E} | corte ${cut}${datesArg ? " en " + datesArg.join(",") : " (todos los días)"}`);
  console.log(`Slots en agenda: ${snap.size} | después del corte: ${after.length} | se quedan: ${snap.size - del.length}`);
  Object.keys(summary).sort().forEach((k) => console.log(" ", k, JSON.stringify(summary[k])));
  if (straddle.length) console.log(`OJO: ${straddle.length} slots empiezan antes de ${cut} pero terminan después (también se borran si están libres)`);
  if (busy.length) {
    console.log(`Slots con reunión después del corte (NO se borran — reasignar/cancelar a mano): ${busy.length}`);
    busy.forEach((d) => { const s = d.data(); console.log("   ", s.date, s.startTime, "mesa", s.tableNumber, "meetingId", s.meetingId); });
  }
  const dc = ev.config?.dailyConfig;
  let newDc = null;
  if (updateConfig && dc) {
    newDc = JSON.parse(JSON.stringify(dc));
    for (const [date, d] of Object.entries(newDc)) {
      if (datesArg && !datesArg.includes(date)) continue;
      if (d.endTime && toM(d.endTime) > cutM) d.endTime = cut;
      d.breakBlocks = (d.breakBlocks || []).filter((b) => !b.start || toM(b.start) < cutM).map((b) => (b.end && toM(b.end) > cutM ? { ...b, end: cut } : b));
    }
    console.log("config.dailyConfig nuevo:", JSON.stringify(newDc));
  } else if (updateConfig) console.log("El evento no tiene config.dailyConfig: no se actualiza la config.");
  console.log(`Slots a borrar: ${del.length}`);
  if (!apply) return console.log("DRY-RUN (agrega --apply para escribir)"), process.exit(0);

  const backup = `_delete-agenda-after-backup-${E}-${Date.now()}.json`;
  fs.writeFileSync(backup, JSON.stringify({ eventId: E, cut, dailyConfig: dc || null, slots: del.map((d) => ({ id: d.id, ...d.data() })) }, null, 2));
  console.log("Backup:", backup);
  let done = 0, skipped = 0;
  for (let i = 0; i < del.length; i += 400) {
    const chunk = del.slice(i, i + 400);
    // Relee justo antes de borrar: si alguien agendó en el slot entretanto, se omite.
    const fresh = await db.getAll(...chunk.map((d) => d.ref));
    const b = db.batch();
    fresh.forEach((f) => { if (f.exists && !f.data().meetingId) { b.delete(f.ref); done++; } else skipped++; });
    await b.commit();
  }
  if (newDc) await ref.update({ "config.dailyConfig": newDc });
  console.log(`APLICADO: ${done} slots borrados${skipped ? `, ${skipped} omitidos (cambiaron entretanto)` : ""}${newDc ? " | dailyConfig actualizado" : ""}`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
