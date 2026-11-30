import { randomUUID } from "crypto";

const defaultMessage = (minutes) =>
  `Das Limit an KI-Anfragen ist erreicht. Bitte in ${minutes} Minute(n) weiterarbeiten.`;

/**
 * Einfaches Rate-Limit pro anonymer Sitzung: zufällige ID im Cookie, Zähler nur im Arbeitsspeicher.
 * @param {object} options
 * @param {string} options.cookieName - Name des Sitzungs-Cookies
 * @param {number} options.limit      - Erlaubte Anfragen pro Zeitfenster
 * @param {number} options.windowMs   - Länge des Zeitfensters in Millisekunden
 * @param {(minutes: number, req: object) => string} [options.message] - Eigener Text bei erreichtem Limit
 * @returns Express-Middleware
 */
export function sessionRateLimit({ cookieName, limit, windowMs, message = defaultMessage }) {
  const sessions = new Map(); // id -> { count, resetAt }

  // Abgelaufene Einträge regelmässig entfernen
  setInterval(() => {
    const now = Date.now();
    for (const [id, entry] of sessions) {
      if (entry.resetAt <= now) sessions.delete(id);
    }
  }, windowMs).unref();

  return (req, res, next) => {
    const match = (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${cookieName}=([0-9a-f-]{36})`));
    let id = match?.[1];
    if (!id) {
      id = randomUUID();
      res.cookie(cookieName, id, { httpOnly: true, sameSite: "lax" });
    }

    const now = Date.now();
    let entry = sessions.get(id);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      sessions.set(id, entry);
    }

    if (entry.count >= limit) {
      const minutes = Math.ceil((entry.resetAt - now) / 60000);
      return res.status(429).json({ error: message(minutes, req) });
    }

    entry.count++;
    next();
  };
}
