/**
 * Se carga solo mientras DevTools está abierto.
 * getContent / getHAR leen el cuerpo ya recibido (preview de Network),
 * sin chrome.debugger ni barra amarilla persistente.
 */

function isImageRequest(request) {
  const mime = String(request.response?.content?.mimeType || "").split(";")[0].trim().toLowerCase();
  if (mime.startsWith("image/")) return true;
  const type = String(request._resourceType || "").toLowerCase();
  if (type === "image") return true;
  const url = request.request?.url || "";
  return /\.(png|jpe?g|webp|gif|svg|avif|bmp|ico)(\?|#|$)/i.test(url);
}

function urlsLooselyEqual(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    const left = new URL(a);
    const right = new URL(b);
    left.hash = "";
    right.hash = "";
    if (left.toString() === right.toString()) return true;
    return left.origin + left.pathname === right.origin + right.pathname;
  } catch {
    return a.split("#")[0] === b.split("#")[0];
  }
}

chrome.devtools.network.onRequestFinished.addListener((request) => {
  const status = request.response?.status;
  if (status && status >= 400) return;
  if (!isImageRequest(request)) return;

  request.getContent((body, encoding) => {
    if (!body) return;
    chrome.runtime.sendMessage({
      type: "INGEST_NETWORK_BODY",
      url: request.request.url,
      tabId: chrome.devtools.inspectedWindow.tabId,
      base64: encoding === "base64" ? body : "",
      text: encoding === "base64" ? "" : body,
      contentType: request.response?.content?.mimeType || "",
      statusCode: status,
      size: request.response?.content?.size,
    }).catch(() => {});
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "GET_HAR_CONTENT") return;
  chrome.devtools.network.getHAR((har) => {
    const entry = (har?.entries || []).find((item) => urlsLooselyEqual(item.request?.url, message.url));
    const text = entry?.response?.content?.text;
    if (!text) {
      sendResponse({ ok: false });
      return;
    }
    sendResponse({
      ok: true,
      base64: entry.response.content.encoding === "base64" ? text : "",
      text: entry.response.content.encoding === "base64" ? "" : text,
      contentType: entry.response.content.mimeType || "",
    });
  });
  return true;
});
