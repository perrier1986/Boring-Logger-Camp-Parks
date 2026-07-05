import {
  deletePhoto,
  getPhoto,
  getRevisionCount,
  loadState,
  localDateTime,
  newId,
  putPhoto,
  replaceDatabase,
  requestPersistentStorage,
  saveState,
  storageEstimate
} from "./db.js";
import {
  backupFilename,
  backupToDatabase,
  buildBackup,
  downloadBlob,
  verifyBackup
} from "./backup.js";

let state;
let saveChain = Promise.resolve();
let pendingSaves = 0;
let deferredInstallPrompt;
let photoObjectUrls = [];

const saveStatus = document.querySelector("#saveStatus");
const backupProgress = document.querySelector("#backupProgress");

function getPath(object, path) {
  return path.split(".").reduce((value, key) => value?.[key], object);
}

function setPath(object, path, value) {
  const parts = path.split(".");
  const key = parts.pop();
  const target = parts.reduce((value, part) => value[part], object);
  target[key] = value;
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatSavedTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

function setSaveIndicator(mode, message) {
  saveStatus.className = `save-status ${mode}`;
  saveStatus.querySelector("span:last-child").textContent = message;
}

function queueSave(change) {
  pendingSaves += 1;
  setSaveIndicator("", "Saving locally…");
  saveChain = saveChain
    .catch(() => undefined)
    .then(() => saveState(state, change))
    .then(timestamp => {
      pendingSaves -= 1;
      if (pendingSaves === 0) setSaveIndicator("saved", `Saved ${formatSavedTime(timestamp)}`);
      updateBackupHealth();
    })
    .catch(error => {
      pendingSaves = Math.max(0, pendingSaves - 1);
      setSaveIndicator("error", "SAVE FAILED — tap Backup");
      console.error(error);
      alert(`LOCAL SAVE FAILED\n\n${error.message}\n\nStop entering data until storage is available. Export a backup if possible.`);
      throw error;
    });
  return saveChain;
}

async function flushSaves() {
  await saveChain;
}

function bindStaticFields() {
  document.querySelectorAll("[data-bind]").forEach(control => {
    const value = getPath(state, control.dataset.bind);
    if (control.type === "checkbox") control.checked = Boolean(value);
    else control.value = value ?? "";
  });
}

function onStaticInput(event) {
  const control = event.target.closest("[data-bind]");
  if (!control) return;
  const value = control.type === "checkbox" ? control.checked : control.value;
  const previousValue = getPath(state, control.dataset.bind);
  setPath(state, control.dataset.bind, value);
  queueSave({ type: "field-edit", path: control.dataset.bind, previousValue, value });
}

function activityTemplate(record, index) {
  return `
    <article class="card record-card" data-record="activity" data-id="${record.id}">
      <div class="record-head">
        <div><h3>Activity ${index + 1}</h3><small>${escapeHtml(record.dateTime || "Time not entered")}</small></div>
        <button type="button" class="delete-button" data-delete="activity">Delete</button>
      </div>
      <div class="form-grid">
        <label>Date/time
          <input type="datetime-local" data-field="dateTime" value="${escapeHtml(record.dateTime)}">
        </label>
        <label>Depth (ft bgs)
          <input type="number" inputmode="decimal" step="any" data-field="depth" value="${escapeHtml(record.depth)}">
        </label>
        <label>Activity
          <select data-field="type">
            ${["Mobilization","Safety meeting","Rig setup","Drilling","Casing","Delay","Sample","Grouting","Inspection","Demobilization","Other"].map(value => `<option${record.type === value ? " selected" : ""}>${value}</option>`).join("")}
          </select>
        </label>
        <label>Information provided by
          <input data-field="providedBy" value="${escapeHtml(record.providedBy)}" placeholder="Driller, S&amp;W, Zone 7…">
        </label>
        <label class="wide">Notes
          <textarea data-field="notes">${escapeHtml(record.notes)}</textarea>
        </label>
      </div>
    </article>`;
}

function sampleTemplate(record, index) {
  const conditions = [
    "Hard drilling", "Chatter/bouncing", "Gravel/cobbles suspected", "Loss of circulation",
    "Reduced mud return", "No mud return", "Excess grout/mud take", "Obstruction",
    "Caving/sloughing", "Tooling/bit change"
  ];
  const option = (value, selected) => `<option${value === selected ? " selected" : ""}>${value}</option>`;
  return `
    <article class="card record-card" data-record="samples" data-id="${record.id}">
      <div class="record-head">
        <div><h3>${escapeHtml(record.sampleId || `Sample ${index + 1}`)}</h3><small>${escapeHtml(record.topDepth)}–${escapeHtml(record.bottomDepth)} ft bgs</small></div>
        <button type="button" class="delete-button" data-delete="samples">Delete</button>
      </div>
      <div class="form-grid">
        <label>Sample reason
          <select data-field="reason">
            ${["Routine interval","Soil change","Other"].map(value => option(value, record.reason)).join("")}
          </select>
        </label>
        <label>Sample ID
          <input data-field="sampleId" value="${escapeHtml(record.sampleId)}">
        </label>
        <label>Date/time
          <input type="datetime-local" data-field="dateTime" value="${escapeHtml(record.dateTime)}">
        </label>
        <label>Top depth (ft)
          <input type="number" inputmode="decimal" step="any" data-field="topDepth" value="${escapeHtml(record.topDepth)}">
        </label>
        <label>Bottom depth (ft)
          <input type="number" inputmode="decimal" step="any" data-field="bottomDepth" value="${escapeHtml(record.bottomDepth)}">
        </label>
        <label>Sample type
          <input data-field="sampleType" value="${escapeHtml(record.sampleType)}">
        </label>
        <label>Container
          <input data-field="container" value="${escapeHtml(record.container)}">
        </label>
        <label>Collected by
          <input data-field="collectedBy" value="${escapeHtml(record.collectedBy)}">
        </label>
        <label>Primary material
          <select data-field="primary">
            ${["","Clay","Silt","Sand","Gravel","Mixed"].map(value => option(value, record.primary)).join("")}
          </select>
        </label>
        <label>Secondary material
          <select data-field="secondary">
            ${["","Sandy","Silty","Clayey","Gravelly"].map(value => option(value, record.secondary)).join("")}
          </select>
        </label>
        <label>Color
          <input data-field="color" value="${escapeHtml(record.color)}">
        </label>
        <label>Grain size
          <select data-field="grainSize">
            ${["","Fine","Medium","Coarse","Fine to medium","Fine to coarse","Medium to coarse"].map(value => option(value, record.grainSize)).join("")}
          </select>
        </label>
        <label>Gravel content
          <select data-field="gravel">
            ${["","None observed","Trace","Some","With"].map(value => option(value, record.gravel)).join("")}
          </select>
        </label>
        <label>Plasticity
          <select data-field="plasticity">
            ${["","Nonplastic","Low","Medium","High"].map(value => option(value, record.plasticity)).join("")}
          </select>
        </label>
        <label>Moisture / return
          <select data-field="moisture">
            ${["","Dry","Moist","Wet","Muddy return"].map(value => option(value, record.moisture)).join("")}
          </select>
        </label>
        <label>Odor / staining
          <select data-field="odor">
            ${["","None observed","Odor observed","Staining observed","Odor and staining observed"].map(value => option(value, record.odor)).join("")}
          </select>
        </label>
        <label class="wide">Cuttings description
          <textarea data-field="description" placeholder="Cuttings consist of…; observed from mud rotary returns.">${escapeHtml(record.description)}</textarea>
        </label>
        <label>Drilling rate
          <select data-field="drillingRate">
            ${["","Fast","Moderate","Slow"].map(value => option(value, record.drillingRate)).join("")}
          </select>
        </label>
        <label>Casing depth (ft)
          <input type="number" inputmode="decimal" step="any" data-field="casingDepth" value="${escapeHtml(record.casingDepth)}">
        </label>
        <div class="checkbox-group" aria-label="Drilling conditions">
          ${conditions.map(value => `
            <label class="check-label">
              <input type="checkbox" data-condition="${escapeHtml(value)}"${record.conditions.includes(value) ? " checked" : ""}>
              ${escapeHtml(value)}
            </label>`).join("")}
        </div>
        <label class="check-label wide">
          <input type="checkbox" data-field="groundwaterNotMeasured"${record.groundwaterNotMeasured ? " checked" : ""}>
          Static groundwater level not measured due to mud rotary drilling methods.
        </label>
        <label class="wide">Additional notes
          <textarea data-field="notes">${escapeHtml(record.notes)}</textarea>
        </label>
      </div>
    </article>`;
}

function renderRecords() {
  document.querySelector("#activityList").innerHTML = state.activity.map(activityTemplate).join("");
  document.querySelector("#sampleList").innerHTML = state.samples.map(sampleTemplate).join("");
  document.querySelector("#activityEmpty").classList.toggle("hidden", state.activity.length > 0);
  document.querySelector("#sampleEmpty").classList.toggle("hidden", state.samples.length > 0);
}

function activityRecord() {
  const now = new Date().toISOString();
  return {
    id: newId("activity"),
    dateTime: localDateTime(),
    depth: "",
    type: "Drilling",
    providedBy: "",
    notes: "",
    createdAt: now,
    updatedAt: now
  };
}

function sampleRecord(reason = "Routine interval") {
  const interval = Number(state.project.sampleInterval) || 25;
  const routineSamples = state.samples.filter(sample => sample.reason !== "Soil change");
  const priorBottom = routineSamples.length ? Number(routineSamples.at(-1).bottomDepth) : 0;
  const top = reason === "Routine interval" && Number.isFinite(priorBottom) ? priorBottom : "";
  const bottom = reason === "Routine interval" ? Number(top) + interval : "";
  const changeNumber = state.samples.filter(sample => sample.reason === "Soil change").length + 1;
  const suffix = reason === "Routine interval" ? String(bottom).padStart(3, "0") : `CHG-${String(changeNumber).padStart(2, "0")}`;
  const now = new Date().toISOString();
  return {
    id: newId("sample"),
    reason,
    sampleId: `${state.project.boringId || "BORING"}-${suffix}`,
    dateTime: localDateTime(),
    topDepth: String(top),
    bottomDepth: String(bottom),
    sampleType: "Cuttings from mud rotary returns",
    container: "Jar",
    collectedBy: state.project.loggedBy || "",
    primary: "",
    secondary: "",
    color: "",
    grainSize: "",
    gravel: "",
    plasticity: "",
    moisture: "Muddy return",
    odor: "None observed",
    description: "",
    drillingRate: "",
    conditions: [],
    casingDepth: "",
    groundwaterNotMeasured: state.project.method === "Mud rotary",
    notes: "",
    createdAt: now,
    updatedAt: now
  };
}

function onRecordInput(event) {
  const card = event.target.closest("[data-record]");
  if (!card) return;
  const collection = card.dataset.record;
  const record = state[collection].find(item => item.id === card.dataset.id);
  if (!record) return;

  if (event.target.dataset.condition) {
    const condition = event.target.dataset.condition;
    const previousValue = [...record.conditions];
    if (event.target.checked && !record.conditions.includes(condition)) record.conditions.push(condition);
    if (!event.target.checked) record.conditions = record.conditions.filter(value => value !== condition);
    record.updatedAt = new Date().toISOString();
    queueSave({ type: "record-edit", collection, id: record.id, field: "conditions", previousValue, value: [...record.conditions] });
  } else if (event.target.dataset.field) {
    const field = event.target.dataset.field;
    const previousValue = record[field];
    const value = event.target.type === "checkbox" ? event.target.checked : event.target.value;
    record[field] = value;
    record.updatedAt = new Date().toISOString();
    queueSave({ type: "record-edit", collection, id: record.id, field, previousValue, value });
  } else {
    return;
  }
}

function confirmAction(title, message) {
  const dialog = document.querySelector("#confirmDialog");
  document.querySelector("#dialogTitle").textContent = title;
  document.querySelector("#dialogMessage").textContent = message;
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
  });
}

async function onDelete(event) {
  const button = event.target.closest("[data-delete]");
  if (!button) return;
  const card = button.closest("[data-record]");
  const collection = card.dataset.record;
  if (!await confirmAction("Delete this entry?", "The deletion is recorded, but the entry will no longer appear in exports.")) return;
  const deletedRecord = state[collection].find(item => item.id === card.dataset.id);
  state[collection] = state[collection].filter(item => item.id !== card.dataset.id);
  await queueSave({ type: "record-delete", collection, id: card.dataset.id, deletedRecord });
  renderRecords();
}

function navigate(pageId) {
  document.querySelectorAll(".page").forEach(page => page.classList.toggle("active", page.id === pageId));
  document.querySelectorAll(".nav-item").forEach(item => item.classList.toggle("active", item.dataset.page === pageId));
  window.scrollTo({ top: 0, behavior: "instant" });
  if (pageId === "backup") updateBackupHealth();
  if (pageId === "photos") renderPhotos();
}

async function resizePhoto(file) {
  const maxDimension = 1800;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d", { alpha: false }).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(value => value ? resolve(value) : reject(new Error("Photo conversion failed.")), "image/jpeg", .82);
    });
    return blob;
  } catch {
    return file;
  }
}

async function addPhotos(files) {
  setSaveIndicator("", "Processing photos…");
  for (const file of files) {
    const id = newId("photo");
    const blob = await resizePhoto(file);
    await putPhoto(id, blob);
    const now = new Date().toISOString();
    state.photos.push({
      id,
      mime: blob.type || file.type || "application/octet-stream",
      originalName: file.name,
      dateTime: localDateTime(),
      depth: "",
      category: "Cuttings",
      caption: "",
      size: blob.size,
      createdAt: now
    });
    await queueSave({ type: "photo-add", id, metadata: structuredClone(state.photos.at(-1)) });
  }
  renderPhotos();
}

async function renderPhotos() {
  photoObjectUrls.forEach(URL.revokeObjectURL);
  photoObjectUrls = [];
  const list = document.querySelector("#photoList");
  const token = newId("render");
  list.dataset.token = token;
  const cards = await Promise.all(state.photos.map(async photo => {
    const blob = await getPhoto(photo.id);
    const url = blob ? URL.createObjectURL(blob) : "";
    if (url) photoObjectUrls.push(url);
    return `
      <article class="card photo-card" data-photo-id="${photo.id}">
        ${url ? `<img src="${url}" alt="${escapeHtml(photo.caption || "Field photo")}">` : "<div class=\"empty-state\">Photo data missing</div>"}
        <div class="photo-fields">
          <label>Date/time<input type="datetime-local" data-photo-field="dateTime" value="${escapeHtml(photo.dateTime)}"></label>
          <label>Depth (ft bgs)<input type="number" inputmode="decimal" step="any" data-photo-field="depth" value="${escapeHtml(photo.depth)}"></label>
          <label>Category
            <select data-photo-field="category">
              ${["Location","Setup","Cuttings","Sample jar","Casing","Grout","Loop","Site condition","Other"].map(value => `<option${photo.category === value ? " selected" : ""}>${value}</option>`).join("")}
            </select>
          </label>
          <label>Caption<input data-photo-field="caption" value="${escapeHtml(photo.caption)}"></label>
          <button type="button" class="delete-button" data-delete-photo>Delete photo</button>
        </div>
      </article>`;
  }));
  if (list.dataset.token !== token) return;
  list.innerHTML = cards.join("");
  document.querySelector("#photoEmpty").classList.toggle("hidden", state.photos.length > 0);
}

function onPhotoInput(event) {
  const field = event.target.dataset.photoField;
  if (!field) return;
  const card = event.target.closest("[data-photo-id]");
  const photo = state.photos.find(item => item.id === card.dataset.photoId);
  if (!photo) return;
  const previousValue = photo[field];
  photo[field] = event.target.value;
  queueSave({ type: "photo-edit", id: photo.id, field, previousValue, value: photo[field] });
}

async function onDeletePhoto(event) {
  const button = event.target.closest("[data-delete-photo]");
  if (!button) return;
  const id = button.closest("[data-photo-id]").dataset.photoId;
  if (!await confirmAction("Delete this photo?", "The image will be removed from local storage and future backups.")) return;
  const deletedMetadata = state.photos.find(photo => photo.id === id);
  await deletePhoto(id);
  state.photos = state.photos.filter(photo => photo.id !== id);
  await queueSave({ type: "photo-delete", id, deletedMetadata });
  renderPhotos();
}

function safeFilenamePart(value) {
  return (value || "UNNAMED").replace(/[^a-z0-9_-]+/gi, "-");
}

async function createAndDownloadBackup({ safetyCopy = false } = {}) {
  await flushSaves();
  backupProgress.textContent = "Building backup and calculating checksums…";
  const { blob, manifest } = await buildBackup(state);
  const filename = safetyCopy
    ? backupFilename(state).replace(".zip", "_BEFORE_RESTORE.zip")
    : backupFilename(state);
  downloadBlob(blob, filename);
  if (!safetyCopy) {
    state.meta.lastBackupAt = manifest.createdAt;
    state.meta.lastBackupFilename = filename;
    await queueSave({ type: "backup-created", filename });
  }
  backupProgress.textContent = `Verified ${filename} (${formatBytes(blob.size)}). Move it off this phone.`;
  updateBackupHealth();
  return { blob, filename };
}

async function restoreBackup(file) {
  backupProgress.textContent = "Checking backup integrity…";
  const restored = await backupToDatabase(file);
  const counts = restored.manifest.counts;
  const approved = await confirmAction(
    "Restore verified backup?",
    `This contains ${counts.activities} activities, ${counts.samples} samples, and ${counts.photos} photos. Current data will be replaced after a safety backup downloads.`
  );
  if (!approved) return;
  await createAndDownloadBackup({ safetyCopy: true });
  await replaceDatabase(restored.state, restored.photos, restored.revisions);
  location.reload();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "Unavailable";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

async function updateBackupHealth() {
  const container = document.querySelector("#backupHealth");
  if (!container || !state) return;
  const age = state.meta.lastBackupAt ? Date.now() - new Date(state.meta.lastBackupAt).getTime() : Infinity;
  const recent = age < 12 * 60 * 60 * 1000;
  const estimate = await storageEstimate().catch(() => null);
  const revisions = await getRevisionCount().catch(() => "?");
  container.classList.toggle("good", recent);
  container.innerHTML = `
    <h3>${recent ? "Backup status: current" : "Backup status: action required"}</h3>
    <div class="health-row"><span>Last ZIP created</span><strong>${state.meta.lastBackupAt ? new Date(state.meta.lastBackupAt).toLocaleString() : "Never"}</strong></div>
    <div class="health-row"><span>Activities / samples / photos</span><strong>${state.activity.length} / ${state.samples.length} / ${state.photos.length}</strong></div>
    <div class="health-row"><span>Saved revisions</span><strong>${revisions}</strong></div>
    <div class="health-row"><span>Device app storage</span><strong>${estimate ? `${formatBytes(estimate.usage)} / ${formatBytes(estimate.quota)}` : "Unavailable"}</strong></div>
    <p>${recent ? "Copy the latest ZIP off this phone." : "Create a verified ZIP now, then copy it to another device or drive."}</p>`;
}

async function initialize() {
  try {
    state = await loadState();
    let migrated = false;
    for (const sample of state.samples) {
      if (!sample.reason) {
        sample.reason = "Routine interval";
        migrated = true;
      }
    }
    if (migrated) await queueSave({ type: "schema-migration", detail: "Added sample reason." });
    bindStaticFields();
    renderRecords();
    await renderPhotos();
    setSaveIndicator("saved", `Recovered ${formatSavedTime(state.meta.updatedAt)}`);
    requestPersistentStorage().catch(() => false);
    updateBackupHealth();
  } catch (error) {
    console.error(error);
    setSaveIndicator("error", "STORAGE UNAVAILABLE");
    alert(`Boring Logger could not open local storage:\n\n${error.message}\n\nDo not enter field data in private browsing mode.`);
    return;
  }

  document.addEventListener("input", onStaticInput);
  document.querySelector("#activityList").addEventListener("input", onRecordInput);
  document.querySelector("#sampleList").addEventListener("input", onRecordInput);
  document.querySelector("#activityList").addEventListener("click", onDelete);
  document.querySelector("#sampleList").addEventListener("click", onDelete);
  document.querySelector("#photoList").addEventListener("input", onPhotoInput);
  document.querySelector("#photoList").addEventListener("click", onDeletePhoto);

  document.querySelectorAll("[data-add]").forEach(button => button.addEventListener("click", async () => {
    const collection = button.dataset.add === "activity" ? "activity" : "samples";
    const reason = button.dataset.add === "sample-change" ? "Soil change" : "Routine interval";
    const record = collection === "activity" ? activityRecord() : sampleRecord(reason);
    state[collection].push(record);
    await queueSave({ type: "record-add", collection, record: structuredClone(record) });
    renderRecords();
  }));

  document.querySelectorAll("[data-page]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.page)));
  document.querySelector("#photoInput").addEventListener("change", event => {
    addPhotos([...event.target.files]).catch(handleVisibleError);
    event.target.value = "";
  });
  document.querySelector("#createBackup").addEventListener("click", () => createAndDownloadBackup().catch(handleVisibleError));
  document.querySelector("#restoreInput").addEventListener("change", event => {
    const file = event.target.files[0];
    if (file) restoreBackup(file).catch(handleVisibleError);
    event.target.value = "";
  });
  document.querySelector("#downloadJson").addEventListener("click", async () => {
    await flushSaves();
    const blob = new Blob([JSON.stringify({ format: "boring-logger", version: 1, state }, null, 2)], { type: "application/json" });
    downloadBlob(blob, `BoringLogger_${safeFilenamePart(state.project.boringId)}_records.json`);
  });
  document.querySelector("#getLocation").addEventListener("click", getLocation);
  document.querySelector("#installApp").addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    document.querySelector("#installApp").classList.add("hidden");
  });
}

function handleVisibleError(error) {
  console.error(error);
  backupProgress.textContent = `ERROR: ${error.message}`;
  alert(`Operation failed:\n\n${error.message}`);
}

function getLocation() {
  if (!navigator.geolocation) return alert("Location is not available in this browser.");
  const button = document.querySelector("#getLocation");
  button.textContent = "Getting location…";
  navigator.geolocation.getCurrentPosition(
    position => {
      state.project.latitude = position.coords.latitude.toFixed(7);
      state.project.longitude = position.coords.longitude.toFixed(7);
      bindStaticFields();
      queueSave({ type: "location-update", accuracyMeters: position.coords.accuracy });
      button.textContent = `Location saved (±${Math.round(position.coords.accuracy)} m)`;
    },
    error => {
      button.textContent = "Use current location";
      alert(`Location failed: ${error.message}`);
    },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
  );
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  document.querySelector("#installApp").classList.remove("hidden");
});

window.addEventListener("unhandledrejection", event => {
  console.error("Unhandled rejection", event.reason);
});

window.addEventListener("pagehide", () => {
  if (pendingSaves > 0) console.warn("Page closed with pending local saves.");
});

window.addEventListener("beforeunload", event => {
  if (pendingSaves === 0) return;
  event.preventDefault();
  event.returnValue = "";
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(console.error));
}

initialize();
