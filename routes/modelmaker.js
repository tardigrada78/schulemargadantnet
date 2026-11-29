// Modelmaker: dünner Vermittler zur Anthropic Messages API.
// Es werden keine Schülerdaten, Dateien oder Verläufe gespeichert oder geloggt.
import express, { Router } from "express";
import Anthropic from "@anthropic-ai/sdk";
import { createRequire } from "module";
import path from "path";
import { sessionRateLimit } from "../rateLimit.js";
import { estimateCost, hasPrice } from "../aiCost.js";
import { SYSTEM_PROMPT, getTools } from "./modelmaker_prompt.js";

const router = Router();
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

function envNumber(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const MODEL = process.env.MODELMAKER_MODEL || "claude-sonnet-5-5";
const EFFORT = process.env.MODELMAKER_EFFORT || "medium";
const MAX_TOKENS = envNumber("MODELMAKER_MAX_TOKENS", 32000);
const RATE_LIMIT = envNumber("MODELMAKER_RATE_LIMIT", 150);
const RATE_WINDOW_MIN = envNumber("MODELMAKER_RATE_WINDOW_MIN", 60);
const MAX_REQUEST_MB = envNumber("MODELMAKER_MAX_REQUEST_MB", 8);

// Grenzwerte, die das Frontend kennen muss
const CLIENT_CONFIG = {
  model: MODEL,
  showCost: hasPrice(MODEL),
  maxRequestMb: MAX_REQUEST_MB,
  maxFileKb: envNumber("MODELMAKER_MAX_FILE_KB", 200),
  historyTrimKb: envNumber("MODELMAKER_HISTORY_TRIM_KB", 300),
  maxToolRounds: envNumber("MODELMAKER_MAX_TOOL_ROUNDS", 25),
};

const TOOLS = getTools(CLIENT_CONFIG.maxFileKb);

// Browser-Bibliotheken aus node_modules ausliefern (kein CDN)
const require = createRequire(import.meta.url);
const LIBS = {
  "jszip.js": path.join(path.dirname(require.resolve("jszip/package.json")), "dist/jszip.min.js"),
  "html-to-image.js": path.join(path.dirname(require.resolve("html-to-image/package.json")), "dist/html-to-image.js"),
};

router.get("/lib/:name", (req, res) => {
  if (!Object.hasOwn(LIBS, req.params.name)) return res.sendStatus(404);
  res.sendFile(LIBS[req.params.name]);
});

router.get("/config", (req, res) => res.json(CLIENT_CONFIG));

// Erlaubt sind nur die Blocktypen, die im normalen Ablauf vorkommen. So lassen sich z. B.
// keine eigenen System-Nachrichten oder Bild-URLs einschleusen.
const USER_BLOCKS = ["text", "image", "tool_result"];
const ASSISTANT_BLOCKS = ["text", "thinking", "redacted_thinking", "tool_use", "fallback"];

function cleanBlock(block, allowed) {
  if (!block || !allowed.includes(block.type)) throw new Error("Unerlaubter Blocktyp");
  if (block.type === "image" && block.source?.type !== "base64") throw new Error("Unerlaubte Bildquelle");
  const { cache_control, ...clean } = block; // Caching bestimmt nur der Server
  if (block.type === "tool_result" && Array.isArray(block.content)) {
    clean.content = block.content.map((b) => cleanBlock(b, ["text", "image"]));
  }
  return clean;
}

function cleanMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) throw new Error("messages fehlt");
  return messages.map((message) => {
    if (!["user", "assistant"].includes(message?.role) || !Array.isArray(message.content)) {
      throw new Error("Ungültige Nachricht");
    }
    const allowed = message.role === "user" ? USER_BLOCKS : ASSISTANT_BLOCKS;
    return { role: message.role, content: message.content.map((b) => cleanBlock(b, allowed)) };
  });
}

function apiErrorMessage(error) {
  if (error instanceof Anthropic.RateLimitError) {
    return "Die KI ist gerade stark ausgelastet. Bitte in einer Minute erneut versuchen.";
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return "Die KI antwortet nicht. Bitte erneut versuchen.";
  }
  if (error instanceof Anthropic.BadRequestError) {
    return "Die KI konnte diese Anfrage nicht verarbeiten.";
  }
  if (error?.status === 529 || error?.error?.error?.type === "overloaded_error") {
    return "Die KI ist gerade überlastet. Bitte in einer Minute erneut versuchen.";
  }
  return "Fehler bei der Anfrage an die KI. Bitte erneut versuchen.";
}

router.post(
  "/message",
  sessionRateLimit({ cookieName: "modelmaker_sid", limit: RATE_LIMIT, windowMs: RATE_WINDOW_MIN * 60000 }),
  express.json({ limit: `${MAX_REQUEST_MB}mb` }),
  async (req, res) => {
    let messages;
    try {
      // Aus dem Request wird ausschliesslich "messages" verwendet
      messages = cleanMessages(req.body?.messages);
    } catch (error) {
      return res.status(400).json({ error: `Ungültige Anfrage: ${error.message}` });
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
    });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const ping = setInterval(() => send("ping", {}), 10000);

    try {
      const stream = anthropic.beta.messages.stream({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        // Bei einer Sicherheitsablehnung übernimmt automatisch ein Ersatzmodell
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        thinking: { type: "adaptive" },
        output_config: { effort: EFFORT },
        // Prompt Caching: Werkzeuge + Systemprompt, dazu automatisch der wachsende Verlauf
        system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        cache_control: { type: "ephemeral" },
        tools: TOOLS,
        messages,
      });
      res.on("close", () => {
        if (!res.writableFinished) stream.abort();
      });

      // Fortschritt: welches Werkzeug bzw. wie viel Text gerade entsteht
      let current = "";
      let length = 0;
      let reported = 0;
      stream.on("streamEvent", (event) => {
        if (event.type === "content_block_start") {
          const block = event.content_block;
          current = block.type === "tool_use" ? block.name : block.type;
          length = reported = 0;
          send("status", { block: current, length });
        } else if (event.type === "content_block_delta") {
          length += (event.delta.partial_json ?? event.delta.text ?? "").length;
          if (length - reported >= 500) {
            reported = length;
            send("status", { block: current, length });
          }
        }
      });

      const message = await stream.finalMessage();
      const { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens } = message.usage;
      console.log(
        `Modelmaker: ${message.stop_reason}, input ${input_tokens}, cache gelesen ${cache_read_input_tokens}, ` +
          `cache geschrieben ${cache_creation_input_tokens}, output ${output_tokens}`
      );
      send("done", {
        content: message.content,
        stop_reason: message.stop_reason,
        cost: estimateCost(MODEL, message.usage),
      });
    } catch (error) {
      if (!res.destroyed) {
        console.error("❌ Modelmaker-Fehler:", error.status ?? "", error.message);
        send("error", {
          error: apiErrorMessage(error),
          // Verlauf mit veralteten Thinking-Blöcken: das Frontend bereinigt und wiederholt
          code: error.status === 400 && /thinking|signature/i.test(error.message) ? "history" : undefined,
        });
      }
    } finally {
      clearInterval(ping);
      res.end();
    }
  }
);

// Fehler beim Einlesen des Requests (z. B. zu gross)
router.use((error, req, res, next) => {
  if (error.type === "entity.too.large") {
    return res.status(413).json({ error: "Das Projekt ist zu gross geworden. Bitte laden Sie es herunter und beginnen Sie ein neues." });
  }
  res.status(error.status || 500).json({ error: "Die Anfrage konnte nicht gelesen werden." });
});

export default router;
