// Agrega al formulario de registro del evento la pregunta de selección múltiple
// "¿Qué buscas con estos encuentros?" (campo objetivosEncuentro) en el paso "Networking".
//
// Uso: node scripts/_add-objetivos-encuentro-field.js [eventId] [--apply]
// Sin --apply solo muestra lo que haría. Con --apply guarda un backup de config.formFields
// y config.registrationForm antes de escribir.
const fs = require("fs");
const path = require("path");
const admin = require("firebase-admin");
const sa = require("./serviceAccountKey.json");
admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore();

const EVENT_ID = process.argv.slice(2).find((a) => !a.startsWith("--")) || "6dG1TJD8eeL7Z5QKvevE";
const APPLY = process.argv.includes("--apply");

const FIELD = {
  name: "objetivosEncuentro",
  label: "¿Qué buscas con estos encuentros?",
  type: "multiselect",
  required: true,
  placeholder: "Selecciona una o más opciones",
  options: [
    "Vender mis productos o servicios",
    "Conseguir proveedores",
    "Busco inspiración/mentorías",
    "Busco empresas similares",
    "Complementar mis servicios",
    "Busco distribuidores",
  ].map((v) => ({ value: v, label: v })),
};

(async () => {
  const ref = db.collection("events").doc(EVENT_ID);
  const snap = await ref.get();
  if (!snap.exists) throw new Error(`Evento ${EVENT_ID} no existe`);
  const config = snap.data().config || {};
  const formFields = config.formFields || [];
  const registrationForm = config.registrationForm || null;

  if (formFields.some((f) => f.name === FIELD.name)) {
    console.log(`El campo ${FIELD.name} ya existe. Nada que hacer.`);
    process.exit(0);
  }

  // En formFields va después de "necesidad" (o al final)
  const idx = formFields.findIndex((f) => f.name === "necesidad");
  const nextFields = [...formFields];
  nextFields.splice(idx >= 0 ? idx + 1 : nextFields.length, 0, FIELD);

  // En el stepper va de primero en el paso "Networking" (o en el último paso)
  let nextForm = registrationForm;
  if (registrationForm?.steps?.length) {
    const steps = registrationForm.steps.map((s) => ({ ...s, fields: [...(s.fields || [])] }));
    const step =
      steps.find((s) => s.id === "networking" || /networking/i.test(s.title || "")) || steps[steps.length - 1];
    step.fields.unshift(FIELD.name);
    nextForm = { ...registrationForm, steps };
    console.log(`Paso "${step.title}": ${step.fields.join(", ")}`);
  }

  console.log("Campo:", JSON.stringify(FIELD, null, 2));
  if (!APPLY) {
    console.log("\nDry-run. Ejecuta con --apply para guardar.");
    process.exit(0);
  }

  const backup = path.join(__dirname, `_add-objetivos-encuentro-backup-${EVENT_ID}-${Date.now()}.json`);
  fs.writeFileSync(backup, JSON.stringify({ formFields, registrationForm }, null, 2));
  console.log("Backup:", backup);

  const update = { "config.formFields": nextFields };
  if (nextForm) update["config.registrationForm"] = nextForm;
  await ref.update(update);
  console.log("Guardado.");
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
