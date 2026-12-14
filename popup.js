const $ = (id) => document.getElementById(id);

const toggle = $("proxyToggle");
const toggleCard = $("toggleCard");
const subLabel = $("subLabel");
const statusBadge = $("statusBadge");
const statusText = $("statusText");

const routeYoutube = $("routeYoutube");
const routeAll = $("routeAll");
const routeHint = $("routeHint");
const mainError = $("mainError");

const configInput = $("configInput");
const parseBtn = $("parseBtn");

const manualScheme = $("manualScheme");
const manualPort = $("manualPort");
const manualUser = $("manualUser");
const manualPass = $("manualPass");
const togglePassBtn = $("togglePassBtn");
const saveManualBtn = $("saveManualBtn");

const tabAuto = $("tabAuto");
const tabManual = $("tabManual");
const autoView = $("autoView");
const manualView = $("manualView");

const errorMsg = $("errorMsg");
const tipBox = $("tipBox");
const modalOverlay = $("modalOverlay");
const modalClose = $("modalClose");
const helpLink = $("helpLink");
const manualLink = $("manualLink");
const toast = $("toast");

const DEFAULT_PORT = 10808;

const ROUTE_HINTS = {
  youtube:
    "Через прокси идут только YouTube и связанные с ним домены, остальные сайты — напрямую. Если VPN-клиент выключен, YouTube не откроется.",
  all:
    "Через прокси идёт весь трафик браузера. Если VPN-клиент выключен, сайты не откроются — выключите переключатель."
};

// Копия сохранённых настроек для показа. Источник правды — фоновый скрипт.
const state = { port: DEFAULT_PORT, scheme: "socks5", route: "youtube", user: "", pass: "" };

function showToast(msg) {
  toast.textContent = msg;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 2600);
}

function showError(el, msg) {
  el.textContent = msg;
  el.classList.add("show");
}

function hideError(el) {
  el.classList.remove("show");
}

function switchModalTab(mode) {
  hideError(errorMsg);
  tipBox.classList.remove("show");
  if (mode === "manual") {
    tabManual.classList.add("active");
    tabAuto.classList.remove("active");
    manualView.style.display = "block";
    autoView.style.display = "none";
  } else {
    tabAuto.classList.add("active");
    tabManual.classList.remove("active");
    autoView.style.display = "block";
    manualView.style.display = "none";
  }
}

function syncManualFields() {
  manualScheme.value = state.scheme;
  manualPort.value = state.port || DEFAULT_PORT;
  manualUser.value = state.user || "";
  manualPass.value = state.pass || "";
}

function updateUI() {
  const isChecked = toggle.checked;
  const hasAuth = !!(state.user || state.pass);
  const schemeName = state.scheme === "http" ? "HTTP" : "SOCKS5";
  const meta = `${schemeName} • порт ${state.port}${hasAuth ? " • с паролем" : ""}`;

  routeYoutube.classList.toggle("active", state.route !== "all");
  routeAll.classList.toggle("active", state.route === "all");
  routeHint.textContent = state.route === "all" ? ROUTE_HINTS.all : ROUTE_HINTS.youtube;

  if (isChecked) {
    toggleCard.classList.add("active");
    subLabel.textContent = meta;
    statusBadge.className = "status-badge on";
    statusText.textContent = "Фикс YouTube включён";
  } else {
    toggleCard.classList.remove("active");
    subLabel.textContent = `Нажмите переключатель (${meta})`;
    statusBadge.className = "status-badge off";
    statusText.textContent = "Фикс YouTube выключен";
  }
}

// Берёт настройки из ответа фонового скрипта. syncForm=false оставляет поля ручного ввода как есть.
function applyState(st, syncForm = true) {
  state.port = Number(st.port) || DEFAULT_PORT;
  state.scheme = st.scheme === "http" ? "http" : "socks5";
  state.route = st.routeMode === "all" ? "all" : "youtube";
  state.user = st.proxyUser || "";
  state.pass = st.proxyPass || "";
  toggle.checked = !!st.isProxyEnabled;
  if (syncForm) syncManualFields();
  updateUI();
}

// Отправка команды фоновому скрипту. Любой неуспех превращается в исключение с понятным текстом.
async function send(message) {
  const res = await chrome.runtime.sendMessage(message);
  if (!res || !res.success) {
    throw new Error((res && res.error) || "Фоновый скрипт не ответил. Закройте и снова откройте расширение.");
  }
  return res;
}

// Перечитывает реальное состояние, чтобы переключатель никогда не показывал «включено», если это не так
async function syncState(syncForm = true) {
  try {
    const res = await send({ action: "getState" });
    applyState(res.state, syncForm);
    return true;
  } catch (e) {
    console.error("Ошибка при загрузке состояния:", e);
    return false;
  }
}

async function refresh() {
  if (!(await syncState(true))) {
    syncManualFields();
    updateUI();
    showError(mainError, "Не удалось загрузить настройки. Закройте и снова откройте расширение.");
  }
}

// ---------- Разбор конфига VPN-клиента ----------

function parseConfigText(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Обычный полный JSON
  try {
    return JSON.parse(trimmed);
  } catch (_) {}

  // 2. Если вставили только кусок вида: "inbounds": [ ... ] (в том числе с запятой в конце)
  try {
    let wrapped = trimmed.replace(/,\s*$/, "");
    if (/^"?inbounds"?\s*:/.test(wrapped)) {
      wrapped = `{${wrapped}}`;
    }
    wrapped = wrapped.replace(/,\s*([}\]])/g, "$1");
    return JSON.parse(wrapped);
  } catch (_) {
    return null;
  }
}

function extractCredentials(settings) {
  if (!settings || settings.auth === "noauth") return { user: "", pass: "" };
  const accounts = Array.isArray(settings.accounts) ? settings.accounts : [];
  const acc = accounts.find((a) => a && (a.user || a.pass)) || accounts[0];
  const src = acc || settings;
  return {
    user: src.user ? String(src.user) : "",
    pass: src.pass ? String(src.pass) : ""
  };
}

// Превращает inbound из конфига в { scheme, port, user, pass } или null, если он нам не подходит
function describeInbound(inbound) {
  if (!inbound || typeof inbound !== "object") return null;
  const protocol = String(inbound.protocol || "").toLowerCase();
  const scheme =
    protocol === "socks" || protocol === "socks5" ? "socks5" : protocol === "http" ? "http" : null;
  const port = Number(inbound.port);
  if (!scheme || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { scheme, port, ...extractCredentials(inbound.settings) };
}

// Порядок выбора: SOCKS5 без пароля → HTTP (с паролем он работает) → SOCKS5 с паролем.
// Последний вариант Chrome не поддерживает: фоновый скрипт отклонит его с понятной ошибкой.
function pickProxy(cfg) {
  const inbounds = cfg && Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const found = inbounds.map(describeInbound).filter(Boolean);
  const noAuth = (x) => !x.user && !x.pass;
  return (
    found.find((x) => x.scheme === "socks5" && noAuth(x)) ||
    found.find((x) => x.scheme === "http") ||
    found.find((x) => x.scheme === "socks5") ||
    null
  );
}

// ---------- Сохранение настроек ----------

async function saveSettings(patch, okText) {
  try {
    const res = await send({ action: "saveConfig", ...patch });
    applyState(res.state, true);
    showToast(okText);
    setTimeout(() => modalOverlay.classList.remove("show"), 800);
  } catch (e) {
    showError(errorMsg, e.message);
    await syncState(false);
  }
}

async function setRoute(mode) {
  if (state.route === mode) return;
  hideError(mainError);
  try {
    const res = await send({ action: "saveConfig", routeMode: mode });
    applyState(res.state, false);
  } catch (e) {
    showError(mainError, e.message);
    await syncState(false);
  }
}

// ---------- Обработчики ----------

toggle.addEventListener("change", async () => {
  hideError(mainError);
  const wanted = toggle.checked;
  try {
    const res = await send({ action: "toggleProxy", enabled: wanted });
    applyState(res.state, false);
  } catch (e) {
    showError(mainError, (wanted ? "Не удалось включить: " : "Не удалось выключить: ") + e.message);
    // Показываем реальное состояние, а не то, что нажал пользователь
    if (!(await syncState(false))) {
      toggle.checked = !wanted;
      updateUI();
    }
  }
});

routeYoutube.addEventListener("click", () => setRoute("youtube"));
routeAll.addEventListener("click", () => setRoute("all"));

parseBtn.addEventListener("click", async () => {
  hideError(errorMsg);
  tipBox.classList.remove("show");

  const cfg = parseConfigText(configInput.value);
  if (!cfg) {
    showError(errorMsg, "Это не похоже на правильные настройки. Скопируйте их целиком из вашей программы и вставьте сюда.");
    return;
  }

  const found = pickProxy(cfg);
  if (!found) {
    showError(errorMsg, "Не удалось найти нужные настройки. Возможно, ваша программа работает другим способом. Попробуйте Happ или INCY.");
    tipBox.classList.add("show");
    return;
  }

  const msg =
    found.user || found.pass
      ? "✅ Порт и пароль найдены!"
      : "✅ Настройки найдены! Включите переключатель.";

  await saveSettings(
    { port: found.port, scheme: found.scheme, proxyUser: found.user, proxyPass: found.pass },
    msg
  );
});

saveManualBtn.addEventListener("click", async () => {
  hideError(errorMsg);
  const port = Number(manualPort.value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    showError(errorMsg, "Укажите корректный порт от 1 до 65535.");
    return;
  }

  await saveSettings(
    {
      port,
      scheme: manualScheme.value,
      proxyUser: manualUser.value.trim(),
      proxyPass: manualPass.value.trim()
    },
    "✅ Настройки сохранены!"
  );
});

togglePassBtn.addEventListener("click", () => {
  manualPass.type = manualPass.type === "password" ? "text" : "password";
});

tabAuto.addEventListener("click", () => switchModalTab("auto"));
tabManual.addEventListener("click", () => switchModalTab("manual"));

helpLink.addEventListener("click", () => {
  switchModalTab("auto");
  modalOverlay.classList.add("show");
});

manualLink.addEventListener("click", () => {
  syncManualFields();
  switchModalTab("manual");
  modalOverlay.classList.add("show");
});

modalClose.addEventListener("click", () => {
  modalOverlay.classList.remove("show");
});

modalOverlay.addEventListener("click", (e) => {
  if (e.target === modalOverlay) {
    modalOverlay.classList.remove("show");
  }
});

refresh();
