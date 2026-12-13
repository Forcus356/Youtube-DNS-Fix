const authRetries = new Map();

function setProxy(value) {
  return new Promise((resolve, reject) => {
    chrome.proxy.settings.set({ value: value, scope: "regular" }, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

async function enableProxy(port, proxyUser = "", proxyPass = "") {
  const p = Number(port);
  if (!Number.isInteger(p) || p <= 0 || p > 65535) {
    console.error("Некорректный порт:", port);
    return false;
  }
  const value = {
    mode: "fixed_servers",
    rules: {
      singleProxy: { scheme: "socks5", host: "127.0.0.1", port: p }
    }
  };
  await setProxy(value);
  await chrome.storage.local.set({
    isProxyEnabled: true,
    port: p,
    proxyUser: String(proxyUser || ""),
    proxyPass: String(proxyPass || "")
  });
  return true;
}

async function disableProxy() {
  await setProxy({ mode: "system" });
  await chrome.storage.local.set({ isProxyEnabled: false });
  return true;
}

// Автоматическая авторизация на локальном SOCKS5-прокси (Happ / INCY)
chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details.isProxy) {
      callback({});
      return;
    }

    // Защита от бесконечного цикла при неверном пароле
    const attempt = (authRetries.get(details.requestId) || 0) + 1;
    if (attempt > 2) {
      authRetries.delete(details.requestId);
      callback({});
      return;
    }
    authRetries.set(details.requestId, attempt);
    setTimeout(() => authRetries.delete(details.requestId), 10000);

    chrome.storage.local.get(["isProxyEnabled", "port", "proxyUser", "proxyPass"], (st) => {
      const targetPort = Number(st.port) || 10808;
      const isLocalTarget =
        details.challenger &&
        details.challenger.host === "127.0.0.1" &&
        Number(details.challenger.port) === targetPort;

      if (st.isProxyEnabled && isLocalTarget && (st.proxyUser || st.proxyPass)) {
        callback({
          authCredentials: {
            username: st.proxyUser || "",
            password: st.proxyPass || ""
          }
        });
      } else {
        callback({});
      }
    });
  },
  { urls: ["<all_urls>"] },
  ["asyncBlocking"]
);

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    try {
      if (request.action === "toggleProxy") {
        const ok = request.enabled
          ? await enableProxy(request.port, request.proxyUser, request.proxyPass)
          : await disableProxy();
        sendResponse({ success: ok });
      } else if (request.action === "saveConfig") {
        const p = Number(request.port) || 10808;
        const user = String(request.proxyUser || "");
        const pass = String(request.proxyPass || "");
        await chrome.storage.local.set({ port: p, proxyUser: user, proxyPass: pass });

        const st = await chrome.storage.local.get(["isProxyEnabled"]);
        if (st.isProxyEnabled) {
          await enableProxy(p, user, pass);
        }
        sendResponse({ success: true });
      } else if (request.action === "getState") {
        const st = await chrome.storage.local.get([
          "isProxyEnabled",
          "port",
          "proxyUser",
          "proxyPass"
        ]);
        sendResponse({
          isProxyEnabled: !!st.isProxyEnabled,
          port: st.port || 10808,
          proxyUser: st.proxyUser || "",
          proxyPass: st.proxyPass || ""
        });
      }
    } catch (e) {
      console.error(e);
      sendResponse({ success: false, error: String(e) });
    }
  })();
  return true;
});
