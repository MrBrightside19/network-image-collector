/**
 * Fetch desde la extensión reutilizando la identidad de la pestaña.
 * Chrome no comparte la caché HTTP de la página con el service worker,
 * así que esto puede ir a red; se envía el Referer de la página para
 * no chocar con protección anti-hotlink (403).
 */

let ruleSeq = 1000;

function urlFilterFor(url) {
  try {
    const parsed = new URL(url);
    return `||${parsed.hostname}${parsed.pathname}`;
  } catch {
    return url;
  }
}

/**
 * @param {string} url
 * @param {string} pageUrl
 * @param {RequestCache} [cache]
 * @returns {Promise<Response>}
 */
export async function fetchWithPageReferer(url, pageUrl, cache = "force-cache") {
  const ruleId = (ruleSeq++ % 4000) + 1000;
  const referer = pageUrl || url;
  const requestHeaders = [{ header: "Referer", operation: "set", value: referer }];

  if (chrome.declarativeNetRequest?.updateSessionRules) {
    try {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [
          {
            id: ruleId,
            priority: 1,
            action: { type: "modifyHeaders", requestHeaders },
            condition: {
              urlFilter: urlFilterFor(url),
              initiatorDomains: [chrome.runtime.id],
              resourceTypes: ["xmlhttprequest", "other", "image"],
            },
          },
        ],
      });
    } catch {
      /* sin permiso DNR: se intenta el fetch igual */
    }
  }

  try {
    return await fetch(url, {
      method: "GET",
      cache,
      credentials: "include",
      redirect: "follow",
    });
  } finally {
    if (chrome.declarativeNetRequest?.updateSessionRules) {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
      }).catch(() => {});
    }
  }
}
