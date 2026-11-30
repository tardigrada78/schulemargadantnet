// Sprache der Oberfläche (Deutsch / Englisch)

const STORAGE_KEY = "modelmaker-sprache";

export let language = sessionStorage.getItem(STORAGE_KEY) === "en" ? "en" : "de";
document.documentElement.lang = language;

export function setLanguage(code) {
  language = code;
  document.documentElement.lang = code;
  sessionStorage.setItem(STORAGE_KEY, code);
}

/** Text in der aktuellen Sprache. */
export const t = (de, en) => (language === "en" ? en : de);

/** Beide Sprachen als Elemente: Sichtbar ist per CSS nur die aktuelle, auch nach einem Wechsel. */
export function bilingual(de, en) {
  const fragment = document.createDocumentFragment();
  for (const [code, text] of [["de", de], ["en", en]]) {
    const span = document.createElement("span");
    span.className = code;
    span.textContent = text;
    fragment.append(span);
  }
  return fragment;
}
