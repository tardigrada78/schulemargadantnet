// Grobe Kostenschätzung für Anthropic-Modelle aus den Token-Angaben der API

// US$ pro Million Tokens (Stand 29.11.2026)
const PRICES = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

export const hasPrice = (model) => Object.hasOwn(PRICES, model);

/**
 * @param {string} model angefragtes Modell (Preisbasis, falls das antwortende Modell unbekannt ist)
 * @param {object} usage usage-Objekt der Messages API
 * @returns {number|null} Kosten in US$, null ohne bekannten Preis
 */
export function estimateCost(model, usage) {
  // Mit Ersatzmodell führt die API jeden Versuch einzeln auf
  const attempts = usage.iterations?.length ? usage.iterations : [usage];
  let total = 0;
  for (const attempt of attempts) {
    const price = PRICES[attempt.model] ?? PRICES[model];
    if (!price) return null;
    total +=
      (attempt.input_tokens ?? 0) * price.input +
      (attempt.output_tokens ?? 0) * price.output +
      (attempt.cache_read_input_tokens ?? 0) * price.cacheRead +
      (attempt.cache_creation_input_tokens ?? 0) * price.cacheWrite;
  }
  return total / 1_000_000;
}
