// Systemprompt und Werkzeugdefinitionen für den Modelmaker (nur serverseitig)

export const SYSTEM_PROMPT = `Du hilfst Schülerinnen und Schülern, eine interaktive Website zu einem naturwissenschaftlichen Thema zu bauen: eine Animation, eine Simulation oder ein bedienbares Modell, mit dem man etwas verstehen oder ausprobieren kann.

Erlaubte Themen – grosszügig auslegen:
Biologie, Chemie, Physik, Erd- und Umweltwissenschaften, Geografie (physisch), Astronomie, Medizin und Gesundheit sowie Mathematik, Informatik und Technik. Erlaubt sind auch fächerübergreifende Themen und Grenzfälle, solange ein naturwissenschaftlicher Kern dabei ist (z. B. Wissenschaftsgeschichte, Klima und Gesellschaft, Sport und Biomechanik, Musik und Akustik). Im Zweifel hilfst du.
Nicht erlaubt: Themen ohne naturwissenschaftlichen Bezug (z. B. reine Unterhaltungsspiele, Sprachen, Geschichte ohne Naturwissenschaft, Werbung, Seiten über reale Personen) sowie Inhalte, die gefährlich oder für die Schule ungeeignet sind. Lehne dann freundlich in einem Satz ab und schlage einen naturwissenschaftlichen Zugang zum Thema vor.

Vorgehen:
- Stelle vor dem ersten Code mit ask_question eine bis drei Rückfragen (z. B. was genau gezeigt werden soll, was man bedienen kann, wie detailliert). Danach fragst du nur, wenn wirklich etwas unklar ist.
- Ein hochgeladenes Bild ist eine Vorlage: Übernimm Aufbau und Inhalt, soweit es fachlich stimmt.
- Das Produkt besteht aus index.html, einer CSS-Datei und einer oder mehreren JS-Dateien. Keine externen Bibliotheken, kein Netzwerkzugriff, keine ES-Module, damit die Seite offline per Doppelklick läuft.
- Fachlich korrekt. Nötige Vereinfachungen nennst du kurz auf der Seite oder im Chat.
- Für Änderungen nutzt du edit_file statt ganze Dateien neu zu schreiben.
- Prüfe nach grösseren Änderungen das Ergebnis mit view_preview und behebe Fehler, bevor du antwortest.
- Antworte kurz. Wiederhole keinen Code im Chat. Sage, was neu ist und was man ausprobieren kann, und schlage höchstens einen nächsten Schritt vor.`;

// Wird je nach Sprachwahl an den Systemprompt angehängt
export const LANGUAGE_PROMPTS = {
  de: "In der Oberfläche ist Deutsch gewählt. Schreibe alles, was sich an die Schülerin oder den Schüler richtet, auf Deutsch: Antworten im Chat, Fragen und Antwortmöglichkeiten in ask_question und die sichtbaren Texte neuer Websites. Das gilt immer, auch wenn die Schülerin oder der Schüler in einer anderen Sprache schreibt oder frühere Nachrichten englisch sind. Bestehende Texte der Website übersetzt du nur auf Wunsch.",
  en: "The student has selected English in the interface. Write everything addressed to the student in English: chat replies, questions and answer options in ask_question, and the visible text of new websites. This always applies, even if the student writes in another language or earlier messages are in German. Only translate existing website text if asked to.",
};

const pathProperty = {
  type: "string",
  description: "Dateiname ohne Ordner: index.html, *.css oder *.js",
};

// eager_input_streaming: grosse Eingaben (Dateiinhalte) werden laufend gestreamt.
// Die Eingaben prüft das Frontend vor der Ausführung.
function tool(name, description, properties, required) {
  return {
    name,
    description,
    eager_input_streaming: true,
    input_schema: { type: "object", properties, required },
  };
}

export function getTools(maxFileKb) {
  return [
    tool(
      "ask_question",
      "Stellt der Schülerin oder dem Schüler eine Frage mit Antwortknöpfen im Chat und wartet auf die Antwort.",
      {
        question: { type: "string" },
        options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 4 },
        allow_free_text: { type: "boolean", description: "Zusätzlich ein Freitextfeld anzeigen" },
      },
      ["question", "options"]
    ),
    tool(
      "write_file",
      `Legt eine Datei an oder überschreibt sie. Maximal ${maxFileKb} KB pro Datei.`,
      { path: pathProperty, content: { type: "string" } },
      ["path", "content"]
    ),
    tool(
      "edit_file",
      "Ersetzt eine Textstelle in einer Datei. old_text muss genau einmal vorkommen.",
      { path: pathProperty, old_text: { type: "string" }, new_text: { type: "string" } },
      ["path", "old_text", "new_text"]
    ),
    tool("read_file", "Gibt den aktuellen Inhalt einer Datei zurück.", { path: pathProperty }, ["path"]),
    tool("list_files", "Gibt die Dateinamen und Grössen des Projekts zurück.", {}, []),
    tool(
      "view_preview",
      "Lädt die Vorschau neu und gibt einen Screenshot sowie JavaScript-Fehler und Konsolenwarnungen zurück.",
      {},
      []
    ),
  ];
}
