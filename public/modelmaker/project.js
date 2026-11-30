// Projektzustand (nur im Browser): Dateien, Verlauf, Zwischenstand, ZIP, Bild
import { t } from "./i18n.js";

const STORAGE_KEY = "modelmaker-projekt";
const PROJECT_FILE = "modelmaker-projekt.json";
const MAX_EXPORT_IMAGE_CHARS = 1_000_000; // grössere Bilder kommen nicht in die ZIP
const MAX_ZIP_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_SIDE = 1568;
const MAX_FILES = 20;
const KEEP_SCREENSHOTS = 2;
const KEEP_WRITES = 2;

export const TRIMMED_CONTENT = "[gekürzt – aktuellen Stand mit read_file lesen]";
const OLD_SCREENSHOT = "[alter Screenshot entfernt]";

// cost: geschätzte KI-Kosten dieses Projekts in US$; language: Sprache der letzten Anfrage
export const project = { files: {}, messages: [], cost: 0 };

export function resetProject() {
  project.files = {};
  project.messages = [];
  project.cost = 0;
  delete project.language;
  sessionStorage.removeItem(STORAGE_KEY);
}

export const toolUses = (message) =>
  message?.role === "assistant" ? message.content.filter((b) => b.type === "tool_use") : [];

export const errorResult = (id, text) => ({ type: "tool_result", tool_use_id: id, content: text, is_error: true });

/* ── Dateien ─────────────────────────────────────────────── */

export function checkFile(path, content, maxFileKb, files = project.files) {
  if (typeof path !== "string" || !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(path) || !(path === "index.html" || /\.(css|js)$/.test(path))) {
    return t("Unerlaubter Dateiname. Erlaubt sind nur index.html, *.css und *.js ohne Unterordner.",
      "File name not allowed. Only index.html, *.css and *.js without subfolders are allowed.");
  }
  if (typeof content !== "string") return t("Der Dateiinhalt fehlt.", "The file content is missing.");
  if (new Blob([content]).size > maxFileKb * 1024) return t(`Die Datei ist grösser als ${maxFileKb} KB.`, `The file is larger than ${maxFileKb} KB.`);
  if (!Object.hasOwn(files, path) && Object.keys(files).length >= MAX_FILES) {
    return t(`Es sind höchstens ${MAX_FILES} Dateien erlaubt.`, `At most ${MAX_FILES} files are allowed.`);
  }
  return null;
}

/* ── Verlauf schlank halten ──────────────────────────────── */

// Thinking-Blöcke sind an den unveränderten Verlauf gebunden. Wird der Verlauf gekürzt
// oder neu geladen, müssen sie deshalb weg.
export function stripThinking(messages) {
  return messages
    .map((m) => m.role !== "assistant" ? m : {
      ...m,
      content: m.content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking"),
    })
    .filter((m) => m.content.length > 0);
}

const hasImage = (block) => Array.isArray(block.content) && block.content.some((b) => b.type === "image");

function trimScreenshots(messages, keep) {
  const shots = messages.flatMap((m) => m.content.filter((b) => b.type === "tool_result" && hasImage(b)));
  const old = shots.slice(0, Math.max(0, shots.length - keep));
  for (const block of old) {
    block.content = block.content.map((b) => (b.type === "image" ? { type: "text", text: OLD_SCREENSHOT } : b));
  }
  return old.length > 0;
}

function trimWrites(messages, keep) {
  const writes = messages
    .flatMap(toolUses)
    .filter((b) => b.name === "write_file" && b.input.content !== TRIMMED_CONTENT);
  const old = writes.slice(0, Math.max(0, writes.length - keep));
  for (const block of old) block.input = { ...block.input, content: TRIMMED_CONTENT };
  return old.length > 0;
}

// Grösse des Verlaufs in Zeichen, ohne Bilddaten
const textSize = (messages) => JSON.stringify(messages, (key, value) => (key === "data" ? "" : value)).length;

/** Wird vor jeder neuen Nachricht aufgerufen. */
export function trimHistory(config) {
  let changed = trimScreenshots(project.messages, KEEP_SCREENSHOTS);
  if (textSize(project.messages) > config.historyTrimKb * 1024) {
    changed = trimWrites(project.messages, KEEP_WRITES) || changed;
  }
  if (changed) project.messages = stripThinking(project.messages);
}

/** Notbremse innerhalb einer langen Werkzeug-Schleife: Request unter dem Grössenlimit halten. */
export function fitRequest(config) {
  const limit = config.maxRequestMb * 1024 * 1024 * 0.9;
  const tooLarge = () => new Blob([JSON.stringify(project.messages)]).size > limit;
  if (!tooLarge()) return;
  trimScreenshots(project.messages, 1);
  if (tooLarge()) trimWrites(project.messages, 0);
  project.messages = stripThinking(project.messages);
}

/** Ergänzt fehlende Ergebnisse zu offenen Werkzeugaufrufen, damit der Verlauf gültig ist. */
export function closeOpenToolCalls(reason) {
  const open = toolUses(project.messages.at(-1));
  if (open.length) {
    project.messages.push({ role: "user", content: open.map((b) => errorResult(b.id, reason)) });
  }
}

/* ── Zwischenstand in sessionStorage ─────────────────────── */

export function saveSession() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(project));
  } catch {
    // Speicher voll: ohne Screenshots versuchen
    try {
      const copy = structuredClone(project);
      if (trimScreenshots(copy.messages, 0)) copy.messages = stripThinking(copy.messages);
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
    } catch {
      sessionStorage.removeItem(STORAGE_KEY);
    }
  }
}

export function restoreSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    if (!saved) return false;
    project.files = saved.files;
    project.messages = saved.messages;
    project.cost = Number(saved.cost) || 0;
    project.language = saved.language;
    return true;
  } catch {
    return false;
  }
}

/* ── ZIP ─────────────────────────────────────────────────── */

export async function createZip() {
  const messages = structuredClone(project.messages);
  trimScreenshots(messages, 0);
  for (const block of messages.flatMap((m) => m.content)) {
    if (block.type === "image" && block.source.data.length > MAX_EXPORT_IMAGE_CHARS) {
      delete block.source;
      Object.assign(block, {
        type: "text",
        text: t("[Das hochgeladene Bild ist nicht im Projekt gespeichert.]", "[The uploaded image is not stored in the project.]"),
      });
    }
  }
  const zip = new JSZip();
  for (const [name, content] of Object.entries(project.files)) zip.file(name, content);
  zip.file(PROJECT_FILE, JSON.stringify({ version: 1, files: project.files, messages: stripThinking(messages), cost: project.cost }));
  return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
}

const validMessages = (messages) =>
  Array.isArray(messages) &&
  messages.every((m) => ["user", "assistant"].includes(m?.role) && Array.isArray(m.content) &&
    m.content.every((b) => typeof b?.type === "string" && (b.type !== "tool_use" || (b.input && typeof b.input === "object"))));

/** Liest eine Projekt-ZIP ein, ohne das aktuelle Projekt zu verändern. */
export async function readZip(file, config) {
  const invalid = new Error(t("Das ist keine gültige Modelmaker-ZIP-Datei.", "This is not a valid Modelmaker ZIP file."));
  if (file.size > MAX_ZIP_BYTES) throw new Error(t("Die ZIP-Datei ist zu gross.", "The ZIP file is too large."));
  const zip = await JSZip.loadAsync(file).catch(() => { throw invalid; });
  const entry = zip.file(new RegExp(`(^|/)${PROJECT_FILE.replace(".", "\\.")}$`))[0];
  if (!entry) throw invalid;
  let data;
  try {
    data = JSON.parse(await entry.async("string"));
  } catch {
    throw invalid;
  }
  if (!data?.files || !validMessages(data.messages)) throw invalid;

  const folder = entry.name.slice(0, -PROJECT_FILE.length);
  const files = {};
  for (const name of Object.keys(data.files)) {
    // Die Datei in der ZIP hat Vorrang (sie könnte von Hand bearbeitet worden sein)
    const content = zip.file(folder + name) ? await zip.file(folder + name).async("string") : data.files[name];
    const problem = checkFile(name, content, config.maxFileKb, files);
    if (problem) throw new Error(`${name}: ${problem}`);
    files[name] = content;
  }
  return { files, messages: stripThinking(data.messages), cost: Number(data.cost) || 0 };
}

/* ── Bild ────────────────────────────────────────────────── */

/** Verkleinert das Bild und gibt einen image-Block der Messages API zurück. */
export async function imageToBlock(file) {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(t("Dieses Bild kann nicht gelesen werden (erlaubt sind z. B. JPEG oder PNG).",
      "This image cannot be read (JPEG or PNG work, for example)."));
  });
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff"; // Transparenz wird in JPEG sonst schwarz
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

  // Zeichnungen und Grafiken bleiben als PNG scharf, solange die Datei klein ist
  let url = file.type === "image/png" ? canvas.toDataURL("image/png") : "";
  if (!url || url.length > MAX_EXPORT_IMAGE_CHARS) url = canvas.toDataURL("image/jpeg", 0.85);
  return dataUrlToBlock(url);
}

export function dataUrlToBlock(url) {
  const [, mediaType, data] = url.match(/^data:([^;]+);base64,(.*)$/);
  return { type: "image", source: { type: "base64", media_type: mediaType, data } };
}
