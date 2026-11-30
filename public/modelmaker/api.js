// Kommunikation mit dem Backend (Antwort wird als Server-Sent Events gestreamt)
import { language, t } from "./i18n.js";

const SILENCE_TIMEOUT_MS = 60000; // der Server sendet mindestens alle 10 s ein Lebenszeichen

export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

export async function loadConfig() {
  const response = await fetch("/modelmaker/config");
  if (!response.ok) throw new ApiError(t("Die Konfiguration konnte nicht geladen werden.", "The configuration could not be loaded."));
  return response.json();
}

/**
 * Schickt den Verlauf an das Backend.
 * @returns {Promise<{content: object[], stop_reason: string, cost: number|null}>}
 */
export async function sendMessages(messages, { signal, onStatus }) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  let timer;
  const restartTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(abort, SILENCE_TIMEOUT_MS);
  };

  try {
    restartTimer();
    const response = await fetch(`/modelmaker/message?lang=${language}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new ApiError(data.error || t(`Der Server meldet einen Fehler (${response.status}).`, `The server reports an error (${response.status}).`));
    }

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      restartTimer();
      buffer += value;
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = part.match(/^event: (.*)$/m)?.[1];
        const data = JSON.parse(part.match(/^data: (.*)$/m)?.[1] ?? "{}");
        if (event === "status") onStatus(data);
        else if (event === "error") throw new ApiError(data.error, data.code);
        else if (event === "done") return data;
      }
    }
    throw new ApiError(t("Die Verbindung wurde unterbrochen. Bitte erneut versuchen.", "The connection was interrupted. Please try again."));
  } catch (error) {
    if (error instanceof ApiError || signal.aborted) throw error;
    throw new ApiError(t("Die KI antwortet nicht. Bitte Verbindung prüfen und erneut versuchen.", "The AI is not responding. Please check your connection and try again."));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
