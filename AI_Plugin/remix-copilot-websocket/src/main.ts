import "./style.css";

function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Oberflächenelement fehlt: ${selector}`);
  return element;
}
const messages = requiredElement<HTMLElement>("#messages");
const status = requiredElement<HTMLElement>("#status");
const connection = requiredElement<HTMLElement>("#connection");
const form = requiredElement<HTMLFormElement>("#chat-form");
const prompt = requiredElement<HTMLTextAreaElement>("#prompt");
const sendButton = requiredElement<HTMLButtonElement>("#send");

function showMessage(role: "user" | "assistant", content: string): void {
  const article = document.createElement("article");
  article.className = `message ${role}`;
  const label = document.createElement("strong");
  label.textContent = role === "user" ? "Du" : "Copilot";
  const body = document.createElement("p");
  body.textContent = content;
  article.append(label, body);
  messages.append(article);
  messages.scrollTop = messages.scrollHeight;
}

async function pollConnection(): Promise<void> {
  while (true) {
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      const health = await response.json() as { remixConnected?: boolean; remixFileAccess?: string };
      if (!health.remixConnected) {
        connection.textContent = "Remix-WebSocket nicht verbunden";
      } else if (health.remixFileAccess === "ready") {
        connection.textContent = "Remix verbunden; Dateizugriff erlaubt";
      } else if (health.remixFileAccess === "no-file") {
        connection.textContent = "Remix verbunden; öffne eine Datei im Editor";
      } else if (health.remixFileAccess === "denied") {
        connection.textContent = "Remix-Dateizugriff abgelehnt; Berechtigungsdialog prüfen";
      } else {
        connection.textContent = "Remix verbunden; Dateizugriff wird angefragt ...";
      }
    } catch {
      connection.textContent = "Lokaler Server nicht erreichbar";
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

void pollConnection();

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = prompt.value.trim();
  if (!text) return;
  showMessage("user", text);
  prompt.value = "";
  sendButton.disabled = true;
  status.textContent = "Copilot arbeitet ...";
  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: text }),
    });
    const data = await response.json() as { answer?: string; error?: string };
    if (!response.ok) throw new Error(data.error ?? `Serverfehler (${response.status})`);
    showMessage("assistant", data.answer ?? "Keine Textantwort erhalten.");
    status.textContent = "";
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    sendButton.disabled = false;
    prompt.focus();
  }
});
