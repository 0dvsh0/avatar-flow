const msg = document.getElementById("msg")!;
const btn = document.getElementById("allow") as HTMLButtonElement;

async function requestMic(): Promise<void> {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    msg.textContent = "Microphone allowed! Starting listening…";
    await chrome.runtime.sendMessage({ type: "overlay.toggle_mic" }).catch(() => undefined);
    setTimeout(() => window.close(), 350);
  } catch {
    msg.textContent = "Permission was blocked. Allow Microphone in Chrome's address bar and click again.";
  }
}

btn.addEventListener("click", () => void requestMic());
void requestMic();
