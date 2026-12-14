// YouTube Фикс — фоновый service worker (Manifest V3)

const LOCAL_HOST = "127.0.0.1";
const DEFAULT_PORT = 10808;

// Режим «Только YouTube»: через прокси идут эти домены и все их поддомены,
// остальные сайты открываются напрямую. Нужен ещё домен — добавьте его сюда.
const YOUTUBE_DOMAINS = [
  "youtube.com",
  "youtu.be",
  "yt.be",
  "youtube-nocookie.com",
  "googlevideo.com",
  "ytimg.com",
  "ggpht.com",
  "youtubei.googleapis.com",
  "youtube.googleapis.com",
  "youtubeembeddedplayer.googleapis.com",
  "yt3.googleusercontent.com"
];

// Режим «Весь трафик»: простые имена, localhost и локальные сети идут напрямую
const BYPASS_LIST = [
  "<local>",
  "127.0.0.0/8",
  "[::1]",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16"
];

const SOCKS_AUTH_ERROR =
  "Chrome не поддерживает пароль для SOCKS5. Используйте HTTP-прокси (тип «HTTP») или SOCKS5 без пароля.";
const CONTROL_ERROR =
  "Настройками прокси уже управляет другое расширение или политика браузера. Отключите его и повторите.";

const authRetries = new Map();

// ---------- Проверка значений ----------

function normalizePort(value) {
  const p = Number(value);
  return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : null;
}

function normalizeScheme(value) {
  return value === "http" ? "http" : "socks5";
}

function normalizeRoute(value) {
  return value === "all" ? "all" : "youtube";
}

// ---------- Обёртки над chrome.proxy ----------

function setProxy(value) {
  return new Promise((resolve, reject) => {
    chrome.proxy.settings.set({ value: value, scope: "regular" }, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

// clear() отдаёт управление прокси обратно браузеру, а не «закрепляет» режим system
function clearProxy() {
  return new Promise((resolve, reject) => {
    chrome.proxy.settings.clear({ scope: "regular" }, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

function getControlLevel() {
  return new Promise((resolve) => {
    chrome.proxy.settings.get({ incognito: false }, (details) => {
      resolve(details && details.levelOfControl);
    });
  });
}

// ---------- Построение настроек прокси ----------

// PAC-скрипт: домены из YOUTUBE_DOMAINS — через локальный прокси, остальное напрямую.
// Запасного DIRECT нет специально: если VPN-клиент выключен, YouTube не откроется,
// но и не будет тихо уходить мимо прокси.
function buildPac(scheme, port) {
  const proxy = (scheme === "http" ? "PROXY " : "SOCKS5 ") + LOCAL_HOST + ":" + port;
  return [
    "function FindProxyForURL(url, host) {",
    "  host = host.toLowerCase();",
    "  var domains = " + JSON.stringify(YOUTUBE_DOMAINS) + ";",
    "  for (var i = 0; i < domains.length; i++) {",
    "    var d = domains[i];",
    '    if (host === d || host.slice(-(d.length + 1)) === "." + d) return ' + JSON.stringify(proxy) + ";",
    "  }",
    '  return "DIRECT";',
    "}"
  ].join("\n");
}

function buildProxyValue(cfg) {
  if (cfg.routeMode === "all") {
    return {
      mode: "fixed_servers",
      rules: {
        singleProxy: { scheme: cfg.scheme, host: LOCAL_HOST, port: cfg.port },
        bypassList: BYPASS_LIST
      }
    };
  }
  return {
    mode: "pac_script",
    pacScript: { data: buildPac(cfg.scheme, cfg.port), mandatory: false }
  };
}

async function applyProxy(cfg) {
  await setProxy(buildProxyValue(cfg));

  // Если прокси уже контролирует другое расширение или политика, наши настройки не действуют.
  // Не оставляем в состоянии «включено», когда на деле ничего не работает.
  const level = await getControlLevel();
  if (level === "controlled_by_other_extensions" || level === "not_controllable") {
    await clearProxy().catch(() => {});
    await chrome.storage.local.set({ isProxyEnabled: false });
    throw new Error(CONTROL_ERROR);
  }
}

// ---------- Сохранённые настройки ----------

async function readConfig() {
  const st = await chrome.storage.local.get([
    "isProxyEnabled",
    "port",
    "scheme",
    "routeMode",
    "proxyUser",
    "proxyPass"
  ]);
  return {
    isProxyEnabled: !!st.isProxyEnabled,
    port: normalizePort(st.port) || DEFAULT_PORT,
    scheme: normalizeScheme(st.scheme),
    routeMode: normalizeRoute(st.routeMode),
    proxyUser: String(st.proxyUser || ""),
    proxyPass: String(st.proxyPass || "")
  };
}

function configError(cfg) {
  if (cfg.scheme === "socks5" && (cfg.proxyUser || cfg.proxyPass)) return SOCKS_AUTH_ERROR;
  return "";
}

async function setEnabled(enabled) {
  if (enabled) {
    const cfg = await readConfig();
    const err = configError(cfg);
    if (err) throw new Error(err);
    await applyProxy(cfg);
  } else {
    await clearProxy();
  }
  await chrome.storage.local.set({ isProxyEnabled: enabled });
}

// patch может содержать любые из полей: port, scheme, routeMode, proxyUser, proxyPass
async function updateConfig(patch) {
  const next = await readConfig();

  if (patch.port !== undefined) {
    const p = normalizePort(patch.port);
    if (p === null) throw new Error("Некорректный порт: укажите число от 1 до 65535.");
    next.port = p;
  }
  if (patch.scheme !== undefined) next.scheme = normalizeScheme(patch.scheme);
  if (patch.routeMode !== undefined) next.routeMode = normalizeRoute(patch.routeMode);
  if (patch.proxyUser !== undefined) next.proxyUser = String(patch.proxyUser);
  if (patch.proxyPass !== undefined) next.proxyPass = String(patch.proxyPass);

  const err = configError(next);
  if (err) throw new Error(err);

  // Сначала применяем к браузеру, потом сохраняем: так настройки не расходятся при ошибке
  if (next.isProxyEnabled) await applyProxy(next);
  await chrome.storage.local.set({
    port: next.port,
    scheme: next.scheme,
    routeMode: next.routeMode,
    proxyUser: next.proxyUser,
    proxyPass: next.proxyPass
  });
  return next;
}

// После обновления расширения и запуска браузера приводим реальные настройки прокси
// в соответствие с сохранёнными (например, старая версия включала прокси на весь трафик)
async function resync() {
  try {
    const cfg = await readConfig();
    if (!cfg.isProxyEnabled) return;
    if (configError(cfg)) {
      await clearProxy();
      await chrome.storage.local.set({ isProxyEnabled: false });
    } else {
      await applyProxy(cfg);
    }
  } catch (e) {
    console.error("Не удалось синхронизировать настройки прокси:", e);
  }
}

chrome.runtime.onInstalled.addListener(resync);
chrome.runtime.onStartup.addListener(resync);

// ---------- Автоматический вход на локальный HTTP-прокси ----------
// Работает только для HTTP-прокси с паролем: у SOCKS5-прокси Chrome логин не запрашивает.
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
      const targetPort = Number(st.port) || DEFAULT_PORT;
      const isLocalTarget =
        details.challenger &&
        details.challenger.host === LOCAL_HOST &&
        Number(details.challenger.port) === targetPort;

      // Пароль отдаём только нашему локальному прокси и никому больше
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

// ---------- Сообщения от popup ----------
// Каждый ответ: { success: true, state } или { success: false, error }
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;

  (async () => {
    try {
      let cfg;
      switch (request && request.action) {
        case "toggleProxy":
          await setEnabled(!!request.enabled);
          cfg = await readConfig();
          break;
        case "saveConfig":
          cfg = await updateConfig(request);
          break;
        case "getState":
          cfg = await readConfig();
          break;
        default:
          throw new Error("Неизвестная команда.");
      }
      sendResponse({ success: true, state: cfg });
    } catch (e) {
      console.error(e);
      sendResponse({ success: false, error: e && e.message ? e.message : String(e) });
    }
  })();
  return true;
});
