import { createClient } from "@remix-project/plugin-iframe";
import "./style.css";

type ToolRequest = {
  id: string;
  name: "read_current_file" | "write_file" | "compile_contract";
  arguments: Record<string, unknown>;
};

type ApiResult = {
  ok: boolean;
  result?: unknown;
  error?: string;
};

type CurrentFileSnapshot = {
  path: string;
  content: string;
};

type OllamaMessage = {
  role: "user" | "assistant";
  content: string;
};

type OllamaModel = {
  name: string;
};

const MAX_CURRENT_FILE_CHARS = 120_000;
const MAX_OLLAMA_HISTORY_MESSAGES = 20;
const client = createClient();
function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Oberflächenelement fehlt: ${selector}`);
  return element;
}
const messages = requiredElement<HTMLElement>("#messages");
const status = requiredElement<HTMLElement>("#status");
const connection = requiredElement<HTMLElement>("#connection");
const requestAccessButton = requiredElement<HTMLButtonElement>("#request-access");
const form = requiredElement<HTMLFormElement>("#chat-form");
const prompt = requiredElement<HTMLTextAreaElement>("#prompt");
const sendButton = requiredElement<HTMLButtonElement>("#send");
const providerSelect = requiredElement<HTMLSelectElement>("#provider");
const ollamaControls = requiredElement<HTMLElement>("#ollama-controls");
const ollamaModelSelect = requiredElement<HTMLSelectElement>("#ollama-model");
const refreshModelsButton = requiredElement<HTMLButtonElement>("#refresh-models");
const ollamaHint = requiredElement<HTMLElement>("#ollama-hint");
const ollamaHistory: OllamaMessage[] = [];
let ollamaModelsLoaded = false;
let loadingOllamaModels = false;
let sending = false;

function showMessage(role: "user" | "assistant", content: string): void {
  const article = document.createElement("article");
  article.className = `message ${role}`;
  const label = document.createElement("strong");
  label.textContent = role === "user" ? "Du" : "KI";
  const body = document.createElement("p");
  body.textContent = content;
  article.append(label, body);
  messages.append(article);
  messages.scrollTop = messages.scrollHeight;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function updateSendAvailability(): void {
  sendButton.disabled = sending
    || (providerSelect.value === "ollama" && (!ollamaModelsLoaded || !ollamaModelSelect.value));
  providerSelect.disabled = sending;
  ollamaModelSelect.disabled = sending || loadingOllamaModels || !ollamaModelsLoaded;
  refreshModelsButton.disabled = sending || loadingOllamaModels;
}

async function refreshOllamaModels(): Promise<void> {
  const previousModel = ollamaModelSelect.value;
  loadingOllamaModels = true;
  ollamaModelsLoaded = false;
  ollamaModelSelect.replaceChildren();
  ollamaHint.hidden = false;
  ollamaHint.textContent = "Loading Ollama models...";
  updateSendAvailability();
  try {
    const response = await fetch("/api/ollama/models", { cache: "no-store" });
    const data = await response.json() as { models?: OllamaModel[]; error?: string };
    if (!response.ok) throw new Error(data.error ?? `Ollama models could not be loaded (${response.status}).`);
    const models = Array.isArray(data.models)
      ? data.models.filter((model): model is OllamaModel => Boolean(model && typeof model.name === "string" && model.name.trim()))
      : [];
    if (models.length === 0) {
      ollamaHint.textContent = "No models loaded, or forgot to start the Ollama server?";
      return;
    }
    for (const model of models) {
      const option = document.createElement("option");
      option.value = model.name;
      option.textContent = model.name;
      ollamaModelSelect.append(option);
    }
    ollamaModelSelect.value = models.some((model) => model.name === previousModel) ? previousModel : models[0].name;
    ollamaModelsLoaded = true;
    ollamaHint.hidden = true;
  } catch (error) {
    ollamaHint.textContent = "No models loaded, or forgot to start the Ollama server?";
    status.textContent = `Ollama: ${errorMessage(error)}`;
  } finally {
    loadingOllamaModels = false;
    updateSendAvailability();
  }
}

providerSelect.addEventListener("change", () => {
  const useOllama = providerSelect.value === "ollama";
  ollamaControls.hidden = !useOllama;
  if (useOllama) {
    void refreshOllamaModels();
  } else {
    ollamaHint.hidden = true;
    updateSendAvailability();
  }
});

refreshModelsButton.addEventListener("click", () => {
  void refreshOllamaModels();
});

ollamaModelSelect.addEventListener("change", updateSendAvailability);
updateSendAvailability();

async function readActiveFile(): Promise<CurrentFileSnapshot | undefined> {
  try {
    const path = await client.call("fileManager", "getCurrentFile");
    if (!path) return undefined;
    const content = await client.call("fileManager", "readFile", path);
    if (typeof content !== "string") {
      throw new Error(`Remix hat für ${path} keinen Textinhalt zurückgegeben.`);
    }
    if (content.length > MAX_CURRENT_FILE_CHARS) {
      throw new Error(`Die aktive Datei ist zu groß für den Chat-Kontext (maximal ${MAX_CURRENT_FILE_CHARS} Zeichen).`);
    }
    return { path, content };
  } catch (error) {
    if (/no file selected/i.test(errorMessage(error))) return undefined;
    throw error;
  }
}

async function executeTool(request: ToolRequest): Promise<unknown> {
  const candidate = request.arguments.path;
  if (candidate !== undefined && (typeof candidate !== "string" || !candidate.trim())) {
    throw new Error("path muss ein nicht leerer Textwert sein.");
  }
  const file = candidate;
  switch (request.name) {
    case "read_current_file": {
      const currentFile = file
        ? { path: file, content: await client.call("fileManager", "readFile", file) }
        : await readActiveFile();
      if (!currentFile) {
        throw new Error("In Remix ist keine Datei geöffnet.");
      }
      connection.textContent = "Remix-Dateizugriff erlaubt";
      connection.classList.add("connected");
      return currentFile;
    }
    case "write_file": {
      const path = file;
      const content = request.arguments.content;
      if (!path || typeof content !== "string") {
        throw new Error("write_file benötigt path und einen Textwert content.");
      }
      await client.call("fileManager", "writeFile", path, content);
      let updatedContent: unknown;
      try {
        updatedContent = await client.call("fileManager", "readFile", path);
      } catch (error) {
        throw new Error(`Die Datei wurde geschrieben, aber das erneute Lesen zur Aktualisierung des KI-Kontexts schlug fehl: ${errorMessage(error)}`);
      }
      if (typeof updatedContent !== "string") {
        throw new Error(`Die Datei wurde geschrieben, aber Remix hat beim erneuten Lesen keinen Textinhalt für ${path} zurückgegeben.`);
      }
      return { path, written: true, content: updatedContent };
    }
    case "compile_contract": {
      const path = file ?? await client.call("fileManager", "getCurrentFile");
      if (!path) {
        throw new Error("In Remix ist keine Datei zum Kompilieren geöffnet.");
      }
      if (!path.toLowerCase().endsWith(".sol")) {
        throw new Error(`Die aktuelle Datei ist kein Solidity-Vertrag: ${path}`);
      }
      await client.call("solidity", "compile", path);
      const result = await client.call("solidity", "getCompilationResult");
      return { path, result };
    }
  }
}

async function reportToolResult(id: string, result: ApiResult): Promise<void> {
  const response = await fetch("/api/tools/result", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, ...result }),
  });
  if (!response.ok) {
    throw new Error(`Tool-Ergebnis konnte nicht übermittelt werden (${response.status}).`);
  }
}

let accessCheck: Promise<void> | undefined;

function requestRemixAccess(): Promise<void> {
  if (accessCheck) return accessCheck;
  requestAccessButton.disabled = true;
  connection.textContent = "Remix-Zugriff wird angefragt ...";
  accessCheck = (async () => {
    try {
      const currentFile = await readActiveFile();
      connection.textContent = "Mit Remix verbunden";
      connection.classList.add("connected");
      status.textContent = currentFile
        ? `Aktive Datei gelesen: ${currentFile.path}. Beim Senden wird ihr aktueller Inhalt an den ausgewählten Anbieter übergeben.`
        : "Öffne eine Datei in Remix; ihr Inhalt wird dann beim Senden an den ausgewählten Anbieter übergeben.";
    } catch (error) {
      const message = errorMessage(error);
      connection.textContent = "Remix-Dateizugriff fehlgeschlagen";
      connection.classList.remove("connected");
      status.textContent = `Die aktive Datei konnte nicht gelesen werden. Prüfe Remixes Berechtigungsdialog. Details: ${message}`;
    }
  })().finally(() => {
    accessCheck = undefined;
    requestAccessButton.disabled = false;
  });
  return accessCheck;
}

async function pollTools(): Promise<void> {
  while (true) {
    try {
      const response = await fetch("/api/tools/next", { cache: "no-store" });
      if (response.status === 200) {
        const request = await response.json() as ToolRequest;
        try {
          await reportToolResult(request.id, { ok: true, result: await executeTool(request) });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await reportToolResult(request.id, { ok: false, error: message });
        }
      } else {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    } catch (error) {
      status.textContent = `Remix-Bridge nicht erreichbar: ${error instanceof Error ? error.message : String(error)}`;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  }
}

void client.onload(async () => {
  connection.textContent = "Mit Remix verbunden";
  connection.classList.add("connected");
  await requestRemixAccess();
  void pollTools();
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  connection.textContent = `Remix-Verbindung fehlgeschlagen: ${message}`;
  status.textContent = message;
});

requestAccessButton.addEventListener("click", () => {
  void requestRemixAccess();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = prompt.value.trim();
  if (!text) return;
  const selectedProvider = providerSelect.value;
  const selectedModel = ollamaModelSelect.value;
  if (selectedProvider === "ollama" && (!ollamaModelsLoaded || !selectedModel)) return;

  showMessage("user", text);
  prompt.value = "";
  sending = true;
  updateSendAvailability();
  status.textContent = "Aktive Remix-Datei wird gelesen ...";
  try {
    const currentFile = await readActiveFile();
    status.textContent = currentFile
      ? `Übergebe ${currentFile.path} an ${selectedProvider === "ollama" ? selectedModel : "GitHub Copilot"} ...`
      : "Keine Datei ausgewählt; die Anfrage wird ohne Dateiinhalt gesendet.";
    const isOllama = selectedProvider === "ollama";
    const response = await fetch(isOllama ? "/api/ollama/chat" : "/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(isOllama
        ? {
          prompt: text,
          model: selectedModel,
          messages: ollamaHistory.slice(-MAX_OLLAMA_HISTORY_MESSAGES),
          ...(currentFile ? { currentFile } : {}),
        }
        : { prompt: text, ...(currentFile ? { currentFile } : {}) }),
    });
    const data = await response.json() as { answer?: string; error?: string };
    if (!response.ok) {
      throw new Error(data.error ?? `Serverfehler (${response.status})`);
    }
    const answer = data.answer ?? "Keine Textantwort erhalten.";
    showMessage("assistant", answer);
    if (isOllama) {
      ollamaHistory.push({ role: "user", content: text }, { role: "assistant", content: answer });
      if (ollamaHistory.length > MAX_OLLAMA_HISTORY_MESSAGES) {
        ollamaHistory.splice(0, ollamaHistory.length - MAX_OLLAMA_HISTORY_MESSAGES);
      }
    }
    status.textContent = "";
  } catch (error) {
    status.textContent = `Anfrage fehlgeschlagen: ${errorMessage(error)}`;
  } finally {
    sending = false;
    updateSendAvailability();
    prompt.focus();
  }
});
