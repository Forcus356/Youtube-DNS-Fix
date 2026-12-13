const toggle = document.getElementById("proxyToggle");
const toggleCard = document.getElementById("toggleCard");
const subLabel = document.getElementById("subLabel");
const statusBadge = document.getElementById("statusBadge");
const statusText = document.getElementById("statusText");

const configInput = document.getElementById("configInput");
const parseBtn = document.getElementById("parseBtn");

const manualPort = document.getElementById("manualPort");
const manualUser = document.getElementById("manualUser");
const manualPass = document.getElementById("manualPass");
const togglePassBtn = document.getElementById("togglePassBtn");
const saveManualBtn = document.getElementById("saveManualBtn");

const tabAuto = document.getElementById("tabAuto");
const tabManual = document.getElementById("tabManual");
const autoView = document.getElementById("autoView");
const manualView = document.getElementById("manualView");

const errorMsg = document.getElementById("errorMsg");
const tipBox = document.getElementById("tipBox");
const modalOverlay = document.getElementById("modalOverlay");
const modalClose = document.getElementById("modalClose");
const helpLink = document.getElementById("helpLink");
const manualLink = document.getElementById("manualLink");
const toast = document.getElementById("toast");

window.currentPort = 10808;
window.currentUser = "";
window.currentPass = "";

function showToast(msg) {
  toast.textContent = msg;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 2600);
}

function showError(msg) {
  errorMsg.textContent = msg;
  errorMsg.classList.add("show");
}

function hideError() {
  errorMsg.classList.remove("show");
}

function switchModalTab(mode) {
  hideError();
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
  manualPort.value = window.currentPort || 10808;
  manualUser.value = window.currentUser || "";
  manualPass.value = window.currentPass || "";
}

function updateUI() {
  const isChecked = toggle.checked;
  const hasAuth = !!(window.currentUser || window.currentPass);
  const meta = `Порт ${window.currentPort}${hasAuth ? " • с паролем" : ""}`;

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

function parseConfigText(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Обычный полный JSON
  try {
    return JSON.parse(trimmed);
  } catch (_) {}

  // 2. Если вставили только кусок вида: "inbounds": [ ... ]
  try {
    let wrapped = trimmed.replace(/,\s*([}\]])/g, "$1");
    if (/^"?inbounds"?\s*:/.test(wrapped)) {
      wrapped = `{${wrapped}}`;
    }
    return JSON.parse(wrapped);
  } catch (_) {
    return null;
  }
}

async function applySavedSettings(port, user, pass, toastText) {
  window.currentPort = port;
  window.currentUser = user;
  window.currentPass = pass;
  syncManualFields();

  await chrome.runtime.sendMessage({
    action: "saveConfig",
    port: window.currentPort,
    proxyUser: window.currentUser,
    proxyPass: window.currentPass
  });

  showToast(toastText);
  setTimeout(() => modalOverlay.classList.remove("show"), 800);
  updateUI();
}

async function refresh() {
  try {
    const st = await chrome.runtime.sendMessage({ action: "getState" });
    if (st) {
      window.currentPort = Number(st.port) || 10808;
      window.currentUser = st.proxyUser || "";
      window.currentPass = st.proxyPass || "";
      toggle.checked = !!st.isProxyEnabled;
    }
    syncManualFields();
    updateUI();
  } catch (e) {
    console.error("Ошибка при загрузке состояния:", e);
    syncManualFields();
    updateUI();
  }
}

toggle.addEventListener("change", async () => {
  hideError();
  try {
    const res = await chrome.runtime.sendMessage({
      action: "toggleProxy",
      enabled: toggle.checked,
      port: window.currentPort,
      proxyUser: window.currentUser,
      proxyPass: window.currentPass
    });
    if (res && res.error) {
      showError("Ошибка подключения: " + res.error);
    }
    updateUI();
  } catch (e) {
    showError("Не удалось изменить состояние прокси: " + e.message);
    toggle.checked = !toggle.checked;
    updateUI();
  }
});

parseBtn.addEventListener("click", async () => {
  hideError();
  tipBox.classList.remove("show");

  const cfg = parseConfigText(configInput.value);
  if (!cfg) {
    showError("Это не похоже на правильные настройки. Скопируйте их целиком из вашей программы и вставьте сюда.");
    return;
  }

  const inb = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  // Сначала ищем socks / socks5, затем http
  const found =
    inb.find(i => i && (i.protocol === "socks" || i.protocol === "socks5") && i.port) ||
    inb.find(i => i && i.protocol === "http" && i.port);

  if (found) {
    const port = Number(found.port);
    let user = "";
    let pass = "";

    const settings = found.settings;
    if (settings && settings.auth !== "noauth") {
      if (Array.isArray(settings.accounts) && settings.accounts.length > 0) {
        const acc =
          settings.accounts.find(a => a && (a.user || a.pass)) ||
          settings.accounts[0];
        if (acc) {
          user = acc.user ? String(acc.user) : "";
          pass = acc.pass ? String(acc.pass) : "";
        }
      } else if (settings.user || settings.pass) {
        user = settings.user ? String(settings.user) : "";
        pass = settings.pass ? String(settings.pass) : "";
      }
    }

    const msg = (user || pass)
      ? "✅ Порт и пароль SOCKS5 найдены!"
      : "✅ Настройки найдены! Включите переключатель.";

    await applySavedSettings(port, user, pass, msg);
  } else {
    showError("Не удалось найти нужные настройки. Возможно, ваша программа работает другим способом. Попробуйте Happ или INCY.");
    tipBox.classList.add("show");
  }
});

saveManualBtn.addEventListener("click", async () => {
  hideError();
  const port = Number(manualPort.value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    showError("Укажите корректный порт от 1 до 65535.");
    return;
  }

  const user = manualUser.value.trim();
  const pass = manualPass.value.trim();

  await applySavedSettings(port, user, pass, "✅ Настройки сохранены!");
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
