/**
 * Documento offscreen: solo crea/revoca blob URLs.
 * Recibe base64 porque el ArrayBuffer no sobrevive el port del service worker.
 */

const port = chrome.runtime.connect({ name: "offscreen" });

function bytesFromMessage(message) {
  if (message?.base64) {
    const binary = atob(message.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  const raw = message?.buffer;
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  return null;
}

port.onMessage.addListener((message) => {
  if (message?.type === "OFFSCREEN_CREATE_BLOB") {
    try {
      const bytes = bytesFromMessage(message);
      if (!bytes?.byteLength) throw new Error("Buffer de imagen vacío");
      const blob = new Blob([bytes], {
        type: message.contentType || "application/octet-stream",
      });
      const url = URL.createObjectURL(blob);
      port.postMessage({
        type: "OFFSCREEN_BLOB_RESULT",
        requestId: message.requestId,
        ok: true,
        url,
      });
    } catch (error) {
      port.postMessage({
        type: "OFFSCREEN_BLOB_RESULT",
        requestId: message.requestId,
        ok: false,
        error: error?.message || String(error),
      });
    }
    return;
  }

  if (message?.type === "OFFSCREEN_REVOKE_BLOB" && message.url) {
    URL.revokeObjectURL(message.url);
  }
});
