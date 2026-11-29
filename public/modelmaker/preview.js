// Vorschau: Dateien zu einer Seite zusammensetzen und in einem abgeschotteten iframe anzeigen

const DEBOUNCE_MS = 400;
const READY_TIMEOUT_MS = 5000;
const SETTLE_MS = 1200; // Zeit für Animationen vor dem Screenshot
const SCREENSHOT_TIMEOUT_MS = 10000;
const MAX_LOG_ENTRIES = 50;
const MAX_PNG_CHARS = 700_000;

// Kein Netzwerkzugriff aus der Vorschau
const CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; media-src data: blob:; connect-src data: blob:; worker-src blob:; " +
  "form-action 'none'; base-uri 'none'";

// Läuft nur in der Vorschau (nicht in den Download-Dateien)
function helper() {
  const send = (message) => parent.postMessage({ modelmaker: true, ...message }, "*");
  const log = (kind, text) => send({ type: "log", text: `${kind}: ${String(text).slice(0, 500)}` });
  const describe = (value) => {
    if (value instanceof Error) return value.stack || value.message;
    try { return typeof value === "object" ? JSON.stringify(value) : String(value); } catch { return String(value); }
  };

  addEventListener("error", (event) => {
    if (event.target && event.target !== window) {
      const element = event.target;
      log("Ressource nicht geladen", `<${element.tagName?.toLowerCase()}> ${element.getAttribute?.("src") || element.getAttribute?.("href") || ""}`);
    } else {
      const where = event.filename && event.filename !== "about:srcdoc" ? ` (${event.filename}:${event.lineno})` : "";
      log("Fehler", event.message + where);
    }
  }, true);
  addEventListener("unhandledrejection", (event) => log("Unbehandelte Promise-Ablehnung", describe(event.reason)));
  addEventListener("securitypolicyviolation", (event) => log("Blockiert (kein Netzwerkzugriff)", event.blockedURI));
  for (const level of ["error", "warn"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      log(`console.${level}`, args.map(describe).join(" "));
      original(...args);
    };
  }

  // Damit WebGL-Inhalte auf dem Screenshot erscheinen
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    if (/webgl/.test(type)) options = { ...options, preserveDrawingBuffer: true };
    return getContext.call(this, type, options);
  };

  // Sprunglinks würden in srcdoc die Elternseite laden
  addEventListener("click", (event) => {
    const link = event.target.closest?.('a[href^="#"]');
    if (!link || event.defaultPrevented) return;
    event.preventDefault();
    document.getElementById(decodeURIComponent(link.getAttribute("href").slice(1)))?.scrollIntoView();
  });

  const screenshotLib = window.htmlToImage;
  addEventListener("message", async (event) => {
    if (event.source !== parent || event.data?.type !== "modelmaker-screenshot") return;
    try {
      const root = document.documentElement;
      const width = root.clientWidth;
      const height = Math.min(Math.max(root.scrollHeight, root.clientHeight), 2400);
      const transparent = (color) => color === "rgba(0, 0, 0, 0)";
      const colors = [root, document.body].map((el) => getComputedStyle(el).backgroundColor);
      const png = await screenshotLib.toPng(root, {
        width,
        height,
        pixelRatio: Math.min(1, 1200 / width),
        backgroundColor: colors.find((color) => !transparent(color)) || "#ffffff",
        skipFonts: true,
      });
      send({ type: "screenshot", png });
    } catch (error) {
      send({ type: "screenshot", error: describe(error) });
    }
  });

  addEventListener("load", () => send({ type: "ready" }));
}

let libraryPromise;
const loadLibrary = () =>
  (libraryPromise ??= fetch("/modelmaker/lib/html-to-image.js").then((response) => {
    if (!response.ok) throw new Error("Screenshot-Bibliothek fehlt");
    return response.text();
  }).catch(() => {
    libraryPromise = undefined;
    return "";
  }));

const escapeScript = (code) => code.replace(/<\/(script)/gi, "<\\/$1");
const localName = (url) => url.trim().replace(/^\.\//, "").split(/[?#]/)[0];
const isExternal = (url) => /^([a-z]+:|\/\/)/i.test(url.trim());

/** Setzt die Projektdateien zu einer einzigen HTML-Seite zusammen. */
function assemble(files, library, warnings) {
  const doc = new DOMParser().parseFromString(files["index.html"], "text/html");
  const lookup = (element, attribute) => {
    const url = element.getAttribute(attribute);
    const name = localName(url);
    if (Object.hasOwn(files, name)) return name;
    if (!isExternal(url)) {
      warnings.push(`Datei nicht gefunden: ${url}`);
      element.remove();
    }
    return null;
  };

  for (const link of doc.querySelectorAll('link[rel~="stylesheet"][href]')) {
    const name = lookup(link, "href");
    if (!name) continue;
    const style = doc.createElement("style");
    if (link.media) style.media = link.media;
    style.textContent = files[name].replace(/<\/(style)/gi, "<\\/$1");
    link.replaceWith(style);
  }

  const deferred = [];
  for (const script of doc.querySelectorAll("script[src]")) {
    const name = lookup(script, "src");
    if (!name) continue;
    // sourceURL: Fehlermeldungen nennen Dateiname und richtige Zeile
    script.textContent = `${escapeScript(files[name])}\n//# sourceURL=${name}`;
    if (script.defer) deferred.push(script);
    script.removeAttribute("src");
    script.removeAttribute("defer");
  }
  for (const script of deferred) doc.body.append(script);

  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = CSP;
  const lib = doc.createElement("script");
  lib.textContent = escapeScript(library);
  const own = doc.createElement("script");
  own.textContent = `(${helper})();`;
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  doc.head.prepend(charset, policy, lib, own);

  return (doc.doctype ? "<!DOCTYPE html>\n" : "") + doc.documentElement.outerHTML;
}

export function createPreview(container, getFiles) {
  let frame = null;
  let timer;
  let version = 0;
  let logs = [];
  let waiting = {}; // type -> resolve

  addEventListener("message", (event) => {
    // Nur Nachrichten aus dem aktuellen Vorschau-iframe annehmen
    if (!frame || event.source !== frame.contentWindow || !event.data?.modelmaker) return;
    const { type } = event.data;
    if (type === "log") {
      if (logs.length < MAX_LOG_ENTRIES) logs.push(String(event.data.text));
    } else {
      waiting[type]?.(event.data);
    }
  });

  const waitFor = (type, ms) =>
    new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(null), ms);
      waiting[type] = (data) => {
        clearTimeout(timeout);
        resolve(data);
      };
    });

  /** Lädt die Vorschau sofort neu. Gibt false zurück, wenn es nichts anzuzeigen gibt. */
  async function reload() {
    clearTimeout(timer);
    const current = ++version;
    const library = await loadLibrary();
    if (current !== version) return true;
    const files = getFiles();
    frame?.remove();
    frame = null;
    logs = [];
    waiting = {};
    if (!Object.hasOwn(files, "index.html")) {
      container.classList.add("empty");
      return false;
    }
    container.classList.remove("empty");
    frame = document.createElement("iframe");
    frame.title = "Vorschau";
    frame.setAttribute("sandbox", "allow-scripts"); // bewusst ohne allow-same-origin
    frame.srcdoc = assemble(files, library, logs);
    container.append(frame);
    return true;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(reload, DEBOUNCE_MS);
  }

  /** Für view_preview: Screenshot (falls möglich) und gesammelte Meldungen. */
  async function inspect() {
    if (!(await reload())) return null;
    const ready = await waitFor("ready", READY_TIMEOUT_MS);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    const answer = waitFor("screenshot", SCREENSHOT_TIMEOUT_MS);
    frame?.contentWindow.postMessage({ type: "modelmaker-screenshot" }, "*");
    const shot = await answer;
    const notes = [...logs];
    if (!ready) notes.push("Hinweis: Die Seite hat nicht fertig geladen.");
    const png = shot?.png ? await shrink(shot.png) : null;
    if (!png) notes.push(`Hinweis: Kein Screenshot möglich. ${shot?.error ?? "Zeitüberschreitung."}`);
    return { png, notes };
  }

  return { reload, schedule, inspect };
}

// Sehr grosse PNGs als JPEG neu speichern, damit der Verlauf klein bleibt
async function shrink(url) {
  if (!url.startsWith("data:image/png")) return null;
  if (url.length <= MAX_PNG_CHARS) return url;
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.85);
}
