import { getAllPhotos, getAllRevisions } from "./db.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let k = 0; k < 8; k++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function write16(view, offset, value) { view.setUint16(offset, value, true); }
function write32(view, offset, value) { view.setUint32(offset, value, true); }

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  };
}

export function createZip(files) {
  const normalized = files.map(file => {
    const data = file.data instanceof Uint8Array ? file.data : encoder.encode(file.data);
    return { name: file.name, nameBytes: encoder.encode(file.name), data, crc: crc32(data) };
  });
  const localSize = normalized.reduce((sum, file) => sum + 30 + file.nameBytes.length + file.data.length, 0);
  const centralSize = normalized.reduce((sum, file) => sum + 46 + file.nameBytes.length, 0);
  const output = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(output.buffer);
  const stamp = dosDateTime();
  let offset = 0;
  const localOffsets = [];

  for (const file of normalized) {
    localOffsets.push(offset);
    write32(view, offset, 0x04034b50);
    write16(view, offset + 4, 20);
    write16(view, offset + 6, 0x0800);
    write16(view, offset + 8, 0);
    write16(view, offset + 10, stamp.time);
    write16(view, offset + 12, stamp.date);
    write32(view, offset + 14, file.crc);
    write32(view, offset + 18, file.data.length);
    write32(view, offset + 22, file.data.length);
    write16(view, offset + 26, file.nameBytes.length);
    write16(view, offset + 28, 0);
    output.set(file.nameBytes, offset + 30);
    output.set(file.data, offset + 30 + file.nameBytes.length);
    offset += 30 + file.nameBytes.length + file.data.length;
  }

  const centralOffset = offset;
  normalized.forEach((file, index) => {
    write32(view, offset, 0x02014b50);
    write16(view, offset + 4, 20);
    write16(view, offset + 6, 20);
    write16(view, offset + 8, 0x0800);
    write16(view, offset + 10, 0);
    write16(view, offset + 12, stamp.time);
    write16(view, offset + 14, stamp.date);
    write32(view, offset + 16, file.crc);
    write32(view, offset + 20, file.data.length);
    write32(view, offset + 24, file.data.length);
    write16(view, offset + 28, file.nameBytes.length);
    write16(view, offset + 30, 0);
    write16(view, offset + 32, 0);
    write16(view, offset + 34, 0);
    write16(view, offset + 36, 0);
    write32(view, offset + 38, 0);
    write32(view, offset + 42, localOffsets[index]);
    output.set(file.nameBytes, offset + 46);
    offset += 46 + file.nameBytes.length;
  });

  write32(view, offset, 0x06054b50);
  write16(view, offset + 4, 0);
  write16(view, offset + 6, 0);
  write16(view, offset + 8, normalized.length);
  write16(view, offset + 10, normalized.length);
  write32(view, offset + 12, centralSize);
  write32(view, offset + 16, centralOffset);
  write16(view, offset + 20, 0);
  return new Blob([output], { type: "application/zip" });
}

export async function parseZip(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const files = new Map();
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const expectedCrc = view.getUint32(offset + 14, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    if (flags & 0x08) throw new Error("ZIP data descriptors are not supported.");
    if (method !== 0) throw new Error("This backup uses unsupported ZIP compression.");
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) throw new Error("ZIP is truncated.");
    const name = decoder.decode(bytes.slice(nameStart, nameStart + nameLength));
    const data = bytes.slice(dataStart, dataEnd);
    if (crc32(data) !== expectedCrc) throw new Error(`Integrity check failed for ${name}.`);
    files.set(name, data);
    offset = dataEnd;
  }
  if (!files.size) throw new Error("No readable files were found in the ZIP.");
  return files;
}

async function sha256(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, "0")).join("");
}

function csvValue(value) {
  if (Array.isArray(value)) value = value.join("; ");
  if (value === null || value === undefined) value = "";
  return `"${String(value).replaceAll('"', '""')}"`;
}

function rowsToCsv(rows, columns) {
  const header = columns.map(([label]) => csvValue(label)).join(",");
  const body = rows.map(row => columns.map(([, key]) => csvValue(row[key])).join(",")).join("\r\n");
  return `\ufeff${header}\r\n${body}${body ? "\r\n" : ""}`;
}

function projectCsv(state) {
  return rowsToCsv([state.project], [
    ["Project", "project"], ["Job No.", "jobNumber"], ["Permit No.", "permitNumber"],
    ["Boring ID", "boringId"], ["Well ID", "wellId"], ["Date", "date"],
    ["Logged By", "loggedBy"], ["Driller", "driller"], ["Method", "method"],
    ["Planned Depth ft", "plannedDepth"], ["Latitude", "latitude"], ["Longitude", "longitude"]
  ]);
}

function activityCsv(state) {
  return rowsToCsv(state.activity, [
    ["ID", "id"], ["Date/Time", "dateTime"], ["Depth ft bgs", "depth"], ["Activity", "type"],
    ["Provided By", "providedBy"], ["Notes", "notes"], ["Created", "createdAt"], ["Updated", "updatedAt"]
  ]);
}

function sampleCsv(state) {
  return rowsToCsv(state.samples, [
    ["ID", "id"], ["Sample Reason", "reason"], ["Sample ID", "sampleId"], ["Top ft", "topDepth"], ["Bottom ft", "bottomDepth"],
    ["Date/Time", "dateTime"], ["Sample Type", "sampleType"], ["Container", "container"],
    ["Collected By", "collectedBy"], ["Primary Material", "primary"], ["Secondary Material", "secondary"],
    ["Color", "color"], ["Grain Size", "grainSize"], ["Gravel Content", "gravel"],
    ["Plasticity", "plasticity"], ["Moisture/Return", "moisture"], ["Odor/Staining", "odor"],
    ["Description", "description"], ["Drilling Rate", "drillingRate"], ["Conditions", "conditions"],
    ["Casing Depth ft", "casingDepth"], ["Notes", "notes"], ["Created", "createdAt"], ["Updated", "updatedAt"]
  ]);
}

function installationCsv(state) {
  return rowsToCsv([{ ...state.installation, ...Object.fromEntries(Object.entries(state.safety).map(([key, value]) => [`safety_${key}`, value])) }], [
    ["Casing Diameter in", "casingDiameter"], ["Casing Depth ft", "casingDepth"],
    ["Seal Start ft", "sealStart"], ["Seal Bottom ft", "sealBottom"], ["Cement Type", "cementType"],
    ["Seal Tremie", "sealTremie"], ["Inspector Time", "inspectorTime"], ["Casing Notes", "casingNotes"],
    ["Total Depth ft", "totalDepth"], ["Loop Type", "loopType"], ["Loop Time", "loopTime"],
    ["Grout Product", "groutProduct"], ["Grout Start", "groutStart"], ["Grout End", "groutEnd"],
    ["Batches", "batches"], ["Grout Volume", "groutVolume"], ["Tremie Maintained", "tremieMaintained"],
    ["Grout Notes", "groutNotes"], ["Safety Meeting", "safety_meetingHeld"],
    ["Safety Meeting Time", "safety_meetingTime"], ["Attendees/Topics", "safety_attendees"],
    ["Utility Markings", "safety_markingsObserved"], ["Ticket", "safety_ticket"], ["Safety Notes", "safety_notes"]
  ]);
}

function extensionFor(mime) {
  return { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" }[mime] ?? "bin";
}

export async function buildBackup(state) {
  const [photos, revisions] = await Promise.all([getAllPhotos(), getAllRevisions()]);
  const files = [
    { name: "database.json", data: JSON.stringify({ format: "boring-logger", version: 1, state }, null, 2) },
    { name: "audit/revisions.json", data: JSON.stringify(revisions, null, 2) },
    { name: "csv/Boring_Header.csv", data: projectCsv(state) },
    { name: "csv/Daily_Activity_Log.csv", data: activityCsv(state) },
    { name: "csv/Sample_Log.csv", data: sampleCsv(state) },
    { name: "csv/Installation_Grouting_Log.csv", data: installationCsv(state) }
  ];
  for (const photo of photos) {
    const metadata = state.photos.find(item => item.id === photo.id);
    const bytes = new Uint8Array(await photo.blob.arrayBuffer());
    files.push({ name: `photos/${photo.id}.${extensionFor(metadata?.mime ?? photo.blob.type)}`, data: bytes });
  }

  const checksums = {};
  for (const file of files) {
    const bytes = file.data instanceof Uint8Array ? file.data : encoder.encode(file.data);
    checksums[file.name] = await sha256(bytes);
  }
  const manifest = {
    format: "boring-logger-backup",
    version: 1,
    createdAt: new Date().toISOString(),
    boringId: state.project.boringId,
    counts: { activities: state.activity.length, samples: state.samples.length, photos: photos.length },
    checksums
  };
  files.unshift({ name: "manifest.json", data: JSON.stringify(manifest, null, 2) });
  const blob = createZip(files);
  await verifyBackup(blob);
  return { blob, manifest };
}

export async function verifyBackup(blob) {
  const files = await parseZip(blob);
  const manifestBytes = files.get("manifest.json");
  const databaseBytes = files.get("database.json");
  if (!manifestBytes || !databaseBytes) throw new Error("Backup is missing its manifest or database.");
  const manifest = JSON.parse(decoder.decode(manifestBytes));
  if (manifest.format !== "boring-logger-backup" || manifest.version !== 1) throw new Error("Unsupported backup format.");
  for (const [name, expected] of Object.entries(manifest.checksums ?? {})) {
    const bytes = files.get(name);
    if (!bytes) throw new Error(`Backup is missing ${name}.`);
    if (await sha256(bytes) !== expected) throw new Error(`SHA-256 verification failed for ${name}.`);
  }
  const database = JSON.parse(decoder.decode(databaseBytes));
  if (database.format !== "boring-logger" || database.version !== 1 || !database.state) {
    throw new Error("Backup database format is invalid.");
  }
  return { files, manifest, state: database.state };
}

export async function backupToDatabase(blob) {
  const verified = await verifyBackup(blob);
  const photos = [];
  for (const metadata of verified.state.photos ?? []) {
    const prefix = `photos/${metadata.id}.`;
    const match = [...verified.files.entries()].find(([name]) => name.startsWith(prefix));
    if (!match) throw new Error(`Photo data is missing for ${metadata.id}.`);
    photos.push({ id: metadata.id, blob: new Blob([match[1]], { type: metadata.mime || "application/octet-stream" }) });
  }
  const auditBytes = verified.files.get("audit/revisions.json");
  const revisions = auditBytes ? JSON.parse(decoder.decode(auditBytes)) : [];
  if (!Array.isArray(revisions)) throw new Error("Backup audit journal is invalid.");
  return { state: verified.state, photos, revisions, manifest: verified.manifest };
}

export function backupFilename(state, date = new Date()) {
  const id = (state.project.boringId || "UNNAMED").replace(/[^a-z0-9_-]+/gi, "-");
  const stamp = date.toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 13);
  return `BoringLogger_${id}_${stamp}.zip`;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
