// Werkzeuge, die das Frontend ausführt (ask_question liegt in main.js, da es die Oberfläche braucht)
import { project, checkFile, dataUrlToBlock, TRIMMED_CONTENT } from "./project.js";

const ok = (content) => ({ content });
const fail = (content) => ({ content, is_error: true });

/**
 * @returns {Promise<{content: string|object[], is_error?: boolean}>}
 */
export async function runTool(name, input, { config, preview }) {
  const { path } = input;
  const exists = typeof path === "string" && Object.hasOwn(project.files, path);
  const missing = () => fail(`Die Datei ${path} gibt es nicht.`);

  switch (name) {
    case "write_file": {
      const problem = input.content === TRIMMED_CONTENT
        ? "Das ist nur der Platzhalter für gekürzte Inhalte, nicht der Dateiinhalt."
        : checkFile(path, input.content, config.maxFileKb);
      if (problem) return fail(problem);
      project.files[path] = input.content;
      preview.schedule();
      return ok(`${path} gespeichert.`);
    }

    case "edit_file": {
      if (!exists) return missing();
      const { old_text: oldText, new_text: newText } = input;
      if (typeof oldText !== "string" || !oldText || typeof newText !== "string") {
        return fail("old_text (nicht leer) und new_text sind erforderlich.");
      }
      const parts = project.files[path].split(oldText);
      if (parts.length !== 2) {
        return fail(parts.length === 1
          ? "old_text kommt in der Datei nicht vor."
          : `old_text kommt ${parts.length - 1}-mal vor. Bitte eine eindeutige Stelle angeben.`);
      }
      const content = parts.join(newText);
      const problem = checkFile(path, content, config.maxFileKb);
      if (problem) return fail(problem);
      project.files[path] = content;
      preview.schedule();
      return ok(`${path} geändert.`);
    }

    case "read_file":
      if (!exists) return missing();
      return ok(project.files[path] || "(Datei ist leer)");

    case "list_files": {
      const list = Object.entries(project.files)
        .map(([file, content]) => `${file} (${new Blob([content]).size} Bytes)`)
        .join("\n");
      return ok(list || "Noch keine Dateien.");
    }

    case "view_preview": {
      const result = await preview.inspect();
      if (!result) return fail("Es gibt noch keine index.html.");
      const text = {
        type: "text",
        text: result.notes.length ? result.notes.join("\n") : "Keine Fehler oder Warnungen.",
      };
      return ok(result.png ? [dataUrlToBlock(result.png), text] : [text]);
    }

    default:
      return fail(`Unbekanntes Werkzeug: ${name}`);
  }
}
