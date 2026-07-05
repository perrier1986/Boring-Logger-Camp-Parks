const DB_NAME = "boring-logger";
const DB_VERSION = 1;
const STATE_KEY = "current";

let databasePromise;

export function newId(prefix = "id") {
  const value = globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${value}`;
}

export function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function localDateTime(date = new Date()) {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 16);
}

export function createDefaultState() {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    meta: {
      createdAt: now,
      updatedAt: now,
      lastBackupAt: "",
      lastBackupFilename: ""
    },
    project: {
      project: "",
      jobNumber: "",
      permitNumber: "",
      boringId: "",
      wellId: "",
      date: localDate(),
      loggedBy: "",
      driller: "",
      method: "Mud rotary",
      plannedDepth: "400",
      sampleInterval: "25",
      latitude: "",
      longitude: ""
    },
    activity: [],
    samples: [],
    installation: {
      casingDiameter: "8",
      casingDepth: "30",
      sealStart: "0",
      sealBottom: "30",
      cementType: "",
      sealTremie: "",
      inspectorTime: "",
      casingNotes: "",
      totalDepth: "",
      loopType: "1¼-inch HDPE U-bend",
      loopTime: "",
      groutProduct: "GeoPro TG Lite / PowerTEC",
      groutStart: "",
      groutEnd: "",
      batches: "",
      groutVolume: "",
      tremieMaintained: "",
      groutNotes: "Mix: 2 bags TG Lite + 1 bag PowerTEC + 33 gallons fresh water."
    },
    safety: {
      meetingHeld: "",
      meetingTime: "",
      attendees: "",
      markingsObserved: "",
      ticket: "",
      notes: "Utility clearance/marking discussed prior to drilling. Utility clearance performed by others."
    },
    photos: []
  };
}

function openDatabase() {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("app")) db.createObjectStore("app");
      if (!db.objectStoreNames.contains("photos")) db.createObjectStore("photos", { keyPath: "id" });
      if (!db.objectStoreNames.contains("revisions")) {
        const revisions = db.createObjectStore("revisions", { keyPath: "sequence", autoIncrement: true });
        revisions.createIndex("timestamp", "timestamp");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Database upgrade blocked by another open app window."));
  });
  return databasePromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error ?? new Error("Database transaction aborted."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Database transaction failed."));
  });
}

export async function loadState() {
  const db = await openDatabase();
  const transaction = db.transaction("app", "readonly");
  const result = await requestResult(transaction.objectStore("app").get(STATE_KEY));
  await transactionDone(transaction);
  if (result) return result;
  const initial = createDefaultState();
  await saveState(initial, { type: "initialize" });
  return initial;
}

export async function saveState(state, change = { type: "edit" }) {
  const db = await openDatabase();
  const transaction = db.transaction(["app", "revisions"], "readwrite");
  state.meta.updatedAt = new Date().toISOString();
  transaction.objectStore("app").put(structuredClone(state), STATE_KEY);
  transaction.objectStore("revisions").add({
    timestamp: state.meta.updatedAt,
    ...change
  });
  await transactionDone(transaction);
  return state.meta.updatedAt;
}

export async function putPhoto(id, blob) {
  const db = await openDatabase();
  const transaction = db.transaction("photos", "readwrite");
  transaction.objectStore("photos").put({ id, blob });
  await transactionDone(transaction);
}

export async function getPhoto(id) {
  const db = await openDatabase();
  const transaction = db.transaction("photos", "readonly");
  const result = await requestResult(transaction.objectStore("photos").get(id));
  await transactionDone(transaction);
  return result?.blob ?? null;
}

export async function deletePhoto(id) {
  const db = await openDatabase();
  const transaction = db.transaction("photos", "readwrite");
  transaction.objectStore("photos").delete(id);
  await transactionDone(transaction);
}

export async function getAllPhotos() {
  const db = await openDatabase();
  const transaction = db.transaction("photos", "readonly");
  const result = await requestResult(transaction.objectStore("photos").getAll());
  await transactionDone(transaction);
  return result;
}

export async function getRevisionCount() {
  const db = await openDatabase();
  const transaction = db.transaction("revisions", "readonly");
  const count = await requestResult(transaction.objectStore("revisions").count());
  await transactionDone(transaction);
  return count;
}

export async function getAllRevisions() {
  const db = await openDatabase();
  const transaction = db.transaction("revisions", "readonly");
  const revisions = await requestResult(transaction.objectStore("revisions").getAll());
  await transactionDone(transaction);
  return revisions;
}

export async function replaceDatabase(state, photos, importedRevisions = []) {
  const db = await openDatabase();
  const transaction = db.transaction(["app", "photos", "revisions"], "readwrite");
  const appStore = transaction.objectStore("app");
  const photoStore = transaction.objectStore("photos");
  const revisions = transaction.objectStore("revisions");
  appStore.clear();
  photoStore.clear();
  revisions.clear();
  state.meta.updatedAt = new Date().toISOString();
  appStore.put(structuredClone(state), STATE_KEY);
  for (const photo of photos) photoStore.put(photo);
  for (const revision of importedRevisions) revisions.add(revision);
  revisions.add({ timestamp: state.meta.updatedAt, type: "restore" });
  await transactionDone(transaction);
}

export async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return false;
  if (await navigator.storage.persisted()) return true;
  return navigator.storage.persist();
}

export async function storageEstimate() {
  if (!navigator.storage?.estimate) return null;
  return navigator.storage.estimate();
}
