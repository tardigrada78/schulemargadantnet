// Oberfläche, Chat und Werkzeug-Schleife
import { loadConfig, sendMessages } from "./api.js";
import { createPreview } from "./preview.js";
import { runTool } from "./tools.js";
import {
  project, resetProject, toolUses, errorResult, stripThinking, trimHistory, fitRequest,
  closeOpenToolCalls, saveSession, restoreSession, createZip, readZip, imageToBlock,
} from "./project.js";

const $ = (id) => document.getElementById(id);
const chat = $("chat");
const input = $("input");
const sendBtn = $("sendBtn");
const imageInput = $("imageInput");
const firstPlaceholder = input.placeholder;

let config;
let controller = null; // gesetzt, solange die KI arbeitet
const preview = createPreview($("preview"), () => project.files);

/* ── Darstellung ─────────────────────────────────────────── */

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function addToChat(node) {
  chat.append(node);
  chat.scrollTop = chat.scrollHeight;
  return node;
}

// Nur **fett** und `Code`; alles andere bleibt reiner Text
function formatted(className, text) {
  const node = element("div", className);
  for (const part of text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/)) {
    if (part.startsWith("**") && part.endsWith("**")) node.append(element("strong", "", part.slice(2, -2)));
    else if (part.startsWith("`") && part.endsWith("`")) node.append(element("code", "", part.slice(1, -1)));
    else node.append(part);
  }
  return node;
}

const notice = (text) => addToChat(element("div", "msg notice", text));

function statusText(block, result) {
  const path = block.input.path;
  if (result?.is_error) {
    return { write_file: `${path} nicht gespeichert`, edit_file: `Änderung an ${path} nicht möglich`, read_file: `${path} nicht gefunden` }[block.name]
      ?? "Werkzeug fehlgeschlagen";
  }
  return {
    write_file: `${path} geschrieben`,
    edit_file: `${path} geändert`,
    read_file: `${path} gelesen`,
    list_files: "Dateien angeschaut",
    view_preview: "Vorschau geprüft",
  }[block.name] ?? block.name;
}

const showStatusLine = (block, result) => addToChat(element("div", "tool-line", statusText(block, result)));

function showMessage(message) {
  for (const block of message.content) {
    if (block.type === "text" && block.text.trim()) {
      addToChat(formatted(`msg ${message.role}`, block.text));
    } else if (block.type === "image" && message.role === "user") {
      const image = element("img", "msg user");
      image.src = `data:${block.source.media_type};base64,${block.source.data}`;
      image.alt = "Hochgeladenes Bild";
      addToChat(image);
    }
  }
}

// Verlauf neu aufbauen (nach Neuladen oder Projekt laden)
function renderHistory() {
  chat.replaceChildren();
  const results = new Map(
    project.messages.flatMap((m) => m.content).filter((b) => b.type === "tool_result").map((b) => [b.tool_use_id, b])
  );
  for (const message of project.messages) {
    showMessage(message);
    for (const block of toolUses(message)) {
      const result = results.get(block.id);
      if (!result) continue;
      if (block.name !== "ask_question") {
        showStatusLine(block, result);
      } else if (!result.is_error) {
        addToChat(formatted("msg assistant", String(block.input.question)));
        addToChat(formatted("msg user", String(result.content)));
      }
    }
  }
}

function setStatus(text) {
  $("status").textContent = text ? `⚙️ ${text}` : "";
}

function showStreamStatus({ block, length }) {
  const size = length ? ` (${Math.round(length / 100) / 10} Tsd. Zeichen)` : "";
  const texts = {
    thinking: "Die KI denkt nach…",
    text: "Die KI antwortet…",
    ask_question: "Eine Frage wird vorbereitet…",
    write_file: `Datei wird geschrieben${size}…`,
    edit_file: `Datei wird geändert${size}…`,
    view_preview: "Vorschau wird geprüft…",
  };
  setStatus(texts[block] ?? "Die KI arbeitet…");
}

function showError(text, retry = false) {
  $("error").hidden = !text;
  $("errorText").textContent = text;
  $("retryBtn").hidden = !retry;
}

function showCost() {
  $("cost").hidden = !config.showCost;
  const amount = project.cost > 0 && project.cost < 0.01 ? "unter US$ 0.01" : `ca. US$ ${project.cost.toFixed(2)}`;
  $("cost").textContent = `Geschätzte KI-Kosten: ${amount}`;
}

function update() {
  const busy = controller !== null;
  const started = project.messages.length > 0;
  input.disabled = sendBtn.disabled = busy;
  $("imageRow").hidden = started;
  input.placeholder = started ? "Was soll als Nächstes passieren?" : firstPlaceholder;
  $("downloadBtn").disabled = !started;
  $("restartBtn").disabled = !Object.hasOwn(project.files, "index.html");
  showCost();

  const names = Object.keys(project.files).sort();
  $("code").replaceChildren(...names.flatMap((name) => [element("h4", "", name), element("pre", "", project.files[name])]));
  if (!names.length) $("code").textContent = "Noch keine Dateien.";
}

/* ── Werkzeug-Schleife ───────────────────────────────────── */

// ask_question: Frage mit Knöpfen anzeigen und auf die Antwort warten
function askQuestion({ question, options, allow_free_text: freeText }, signal) {
  if (typeof question !== "string" || !Array.isArray(options) || options.length < 2 || options.length > 4) {
    return Promise.resolve({ content: "Ungültige Frage: question und 2–4 options sind erforderlich.", is_error: true });
  }
  return new Promise((resolve, reject) => {
    const box = element("div", "msg assistant question");
    box.append(formatted("", question));
    const answer = (text) => {
      box.remove();
      addToChat(formatted("msg assistant", question));
      addToChat(formatted("msg user", text));
      resolve({ content: text });
    };
    for (const option of options) {
      const button = element("button", "", String(option));
      button.type = "button";
      button.onclick = () => answer(String(option));
      box.append(button);
    }
    if (freeText) {
      const form = element("form", "free-text");
      const field = element("input");
      field.placeholder = "Eigene Antwort…";
      field.maxLength = 1000;
      form.append(field, element("button", "", "Senden"));
      form.onsubmit = (event) => {
        event.preventDefault();
        if (field.value.trim()) answer(field.value.trim());
      };
      box.append(form);
    }
    signal.addEventListener("abort", () => reject(new DOMException("Abgebrochen", "AbortError")), { once: true });
    setStatus("");
    addToChat(box);
  });
}

async function runTools(calls, signal) {
  const results = [];
  for (const block of calls) {
    let result;
    if (block.name === "ask_question") {
      result = await askQuestion(block.input, signal);
    } else {
      if (block.name === "view_preview") setStatus("Vorschau wird geprüft…");
      try {
        result = await runTool(block.name, block.input, { config, preview });
      } catch (error) {
        console.error(error);
        result = { content: `Werkzeug fehlgeschlagen: ${error.message}`, is_error: true };
      }
      signal.throwIfAborted();
      showStatusLine(block, result);
    }
    results.push({ type: "tool_result", tool_use_id: block.id, ...result });
  }
  return results;
}

// Arbeitet, bis die KI fertig ist. Beginnt bei offenen Werkzeugaufrufen oder bei einer neuen Anfrage.
async function runLoop() {
  controller = new AbortController();
  const { signal } = controller;
  let rounds = 0;
  let historyCleaned = false;
  showError("");
  update();

  try {
    while (true) {
      const calls = toolUses(project.messages.at(-1));
      if (calls.length) {
        if (++rounds > config.maxToolRounds) {
          closeOpenToolCalls("Limit an Werkzeug-Runden erreicht.");
          notice(`Nach ${config.maxToolRounds} Arbeitsschritten wurde angehalten. Schreiben Sie «weiter», um fortzufahren.`);
          break;
        }
        const results = await runTools(calls, signal);
        project.messages.push({ role: "user", content: results });
        saveSession();
        update();
      }

      setStatus("Die KI arbeitet…");
      fitRequest(config);
      let response;
      try {
        response = await sendMessages(project.messages, { signal, onStatus: showStreamStatus });
      } catch (error) {
        if (error.code !== "history" || historyCleaned) throw error;
        historyCleaned = true;
        project.messages = stripThinking(project.messages);
        continue;
      }
      signal.throwIfAborted();

      const { content, stop_reason: stopReason, cost } = response;
      project.cost += cost ?? 0;
      showCost();
      if (stopReason === "refusal") {
        project.messages.push({ role: "assistant", content: [{ type: "text", text: "Dabei kann ich nicht helfen." }] });
        showMessage(project.messages.at(-1));
        notice("Die KI hat diese Anfrage abgelehnt. Formulieren Sie sie anders oder beginnen Sie ein neues Projekt.");
        break;
      }
      if (content.length === 0) break;
      const message = { role: "assistant", content };
      project.messages.push(message);
      showMessage(message);
      saveSession();

      if (stopReason === "max_tokens") {
        if (!toolUses(message).length) {
          notice("Die Antwort wurde wegen ihrer Länge abgeschnitten. Schreiben Sie «weiter», um fortzufahren.");
          break;
        }
        // Abgeschnittene Werkzeugaufrufe nicht ausführen
        if (++rounds > config.maxToolRounds) throw new Error("Die Antworten der KI sind wiederholt zu lang.");
        project.messages.push({
          role: "user",
          content: toolUses(message).map((b) => errorResult(b.id, "Die Antwort wurde abgeschnitten, nichts ausgeführt. Bitte in kleineren Schritten oder mehreren Dateien arbeiten.")),
        });
        continue;
      }
      if (!toolUses(message).length) {
        if (stopReason === "pause_turn") continue;
        break;
      }
    }
  } catch (error) {
    if (signal.aborted) return;
    console.error(error);
    showError(error.message, true);
  }
  if (signal.aborted) return;
  controller = null;
  setStatus("");
  saveSession();
  update();
  input.focus();
}

async function submit() {
  if (controller) return;
  const text = input.value.trim();
  const file = project.messages.length === 0 ? imageInput.files[0] : null;
  if (!text && !file) return;

  const content = [];
  try {
    if (file) content.push(await imageToBlock(file));
  } catch (error) {
    showError(error.message);
    return;
  }
  content.push({ type: "text", text: text || "Bau eine interaktive Website zu diesem Bild." });

  closeOpenToolCalls("Abgebrochen.");
  trimHistory(config);
  const last = project.messages.at(-1);
  // Nach einem Fehler wartet noch eine unbeantwortete Nachricht: dort anhängen
  if (last?.role === "user") last.content.push(...content);
  else project.messages.push({ role: "user", content });
  showMessage({ role: "user", content });
  input.value = "";
  imageInput.value = "";
  saveSession();
  runLoop();
}

/* ── Projekt ─────────────────────────────────────────────── */

function stopWork() {
  controller?.abort();
  controller = null;
  setStatus("");
  showError("");
}

// Nach Neuladen oder Projekt laden dort weitermachen, wo der Verlauf steht
function showProject() {
  renderHistory();
  preview.reload();
  update();
  const open = toolUses(project.messages.at(-1));
  if (open.length && open.every((b) => b.name === "ask_question")) {
    runLoop();
    return;
  }
  closeOpenToolCalls("Die Seite wurde neu geladen.");
  if (project.messages.at(-1)?.role === "user") {
    showError("Die letzte Anfrage ist noch unbeantwortet.", true);
  }
}

const confirmDiscard = (question) => project.messages.length === 0 || confirm(question);

$("newBtn").addEventListener("click", () => {
  if (!confirmDiscard("Neues Projekt beginnen? Chat und Dateien werden gelöscht. Laden Sie das Projekt vorher herunter, wenn Sie es behalten möchten.")) return;
  stopWork();
  resetProject();
  input.value = imageInput.value = "";
  showProject();
});

$("loadBtn").addEventListener("click", () => $("zipInput").click());

$("zipInput").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file || !confirmDiscard("Projekt laden? Das aktuelle Projekt wird ersetzt.")) return;
  try {
    const loaded = await readZip(file, config);
    stopWork();
    Object.assign(project, loaded);
    saveSession();
    showProject();
  } catch (error) {
    showError(error.message);
  }
});

$("downloadBtn").addEventListener("click", async () => {
  const link = element("a");
  link.href = URL.createObjectURL(await createZip());
  link.download = "modelmaker-projekt.zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

$("restartBtn").addEventListener("click", () => preview.reload());
$("retryBtn").addEventListener("click", () => {
  if (!controller) runLoop();
});

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  submit();
});
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submit();
  }
});

/* ── Start ───────────────────────────────────────────────── */

function modelName(id) {
  const match = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{6,})?$/);
  if (!match) return id;
  const [, family, major, minor] = match;
  return `Claude ${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}

try {
  config = await loadConfig();
  $("modelName").textContent = modelName(config.model);
  restoreSession();
  showProject();
} catch (error) {
  showError(error.message);
  input.disabled = sendBtn.disabled = true;
}
