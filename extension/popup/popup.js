// popup/popup.js
// TutIn Companion Tile Grid Popup Controller

const MIN_SPEED = 0.1;
const MAX_SPEED = 16.0;

const DEFAULTS = {
  speedEnabled: true,
  playbackRate: 1.0,
  speedStep: 0.25,
  rememberPerSite: false,
  siteSpeeds: {},
  overlayEnabled: true,
  sidePanelBtnEnabled: true,
  shortcutsEnabled: true,
  screenshotEnabled: true,
  screenshotDownload: false,
  screenshotAction: 'copy',
  tutinServerUrl: 'http://127.0.0.1:9474'
};

let state = { ...DEFAULTS };
let activeTabId = null;
let activeHost = null;
let saveDebounceTimer = null;

// --- Real TutIn 21-Dot Logo Animation (matches client DotLogo) ---
const LOGO_NS = 'http://www.w3.org/2000/svg';
const LOGO_CELLS = [];
for (let i = 0; i < 25; i++) {
  const r = Math.floor(i / 5);
  const c = i % 5;
  if ((r === 0 || r === 4) && (c === 0 || c === 4)) continue;
  const nx = (c - 2) / 2;
  const ny = (r - 2) / 2;
  LOGO_CELLS.push({ r, c, d: Math.hypot(nx, ny) });
}

const dotLogoEl = document.getElementById('dotLogo');
const brandStatusEl = document.getElementById('brandStatus');
const dotCircles = [];
let logoOnline = false;
let logoTick = 0;
let logoTimer = null;

if (dotLogoEl) {
  for (const cell of LOGO_CELLS) {
    const circle = document.createElementNS(LOGO_NS, 'circle');
    circle.setAttribute('cx', String(3 + cell.c * 6));
    circle.setAttribute('cy', String(3 + cell.r * 6));
    circle.setAttribute('r', '2.15');
    circle.setAttribute('fill', 'currentColor');
    dotLogoEl.appendChild(circle);
    dotCircles.push({ circle, cell });
  }
}

function renderDotLogo() {
  for (const { circle, cell } of dotCircles) {
    if (!logoOnline) {
      circle.style.opacity = '0.28';
      continue;
    }
    const opacity =
      0.35 +
      0.65 * ((Math.sin(logoTick / 4 - cell.d * 1.4) + 1) / 2) * (cell.d < 1.1 ? 1 : 0.6);
    circle.style.opacity = opacity.toFixed(3);
  }
}

function setServerOnlineVisual(online) {
  logoOnline = Boolean(online);
  if (brandStatusEl) {
    brandStatusEl.title = logoOnline ? 'TutIn connected' : 'TutIn offline';
  }
  if (logoTimer) {
    clearInterval(logoTimer);
    logoTimer = null;
  }
  renderDotLogo();
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (logoOnline && !reducedMotion) {
    logoTimer = setInterval(() => {
      logoTick += 1;
      renderDotLogo();
    }, 120);
  }
}

renderDotLogo();

// --- DOM References ---
const switchTiles = document.querySelectorAll('.tile[role="switch"]');
const actionSegBtns = document.querySelectorAll('.seg button[data-action]');
const scopeBtn = document.getElementById('scopeBtn');
const openPanelBtn = document.getElementById('openPanelBtn');

const speedPill = document.getElementById('speedPill');
const speedDownBtn = document.getElementById('speedDown');
const speedUpBtn = document.getElementById('speedUp');
const speedInput = document.getElementById('speedInput');

function clampSpeed(value) {
  const num = parseFloat(value);
  if (!Number.isFinite(num)) return 1.0;
  const clamped = Math.min(MAX_SPEED, Math.max(MIN_SPEED, num));
  return Math.round(clamped * 100) / 100;
}

function formatInputSpeed(speed) {
  const clean = clampSpeed(speed);
  if (Number.isInteger(clean)) return String(clean);
  return clean.toFixed(2).replace(/0$/, '');
}

function resolveAction(action, downloadFlag) {
  if (action === 'note') return 'note';
  if (action === 'download' || action === 'save' || downloadFlag === true) return 'download';
  return 'copy';
}

function getEffectiveSpeed() {
  if (state.rememberPerSite && activeHost && state.siteSpeeds && state.siteSpeeds[activeHost] !== undefined) {
    return clampSpeed(state.siteSpeeds[activeHost]);
  }
  return clampSpeed(state.playbackRate);
}

function updateUI() {
  switchTiles.forEach((tile) => {
    const key = tile.dataset.key;
    tile.setAttribute('aria-checked', String(Boolean(state[key])));
  });

  const currentAction = resolveAction(state.screenshotAction, state.screenshotDownload);
  actionSegBtns.forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.action === currentAction));
  });

  if (scopeBtn) {
    scopeBtn.textContent = state.rememberPerSite ? 'Site' : 'All';
  }

  const speed = getEffectiveSpeed();
  if (document.activeElement !== speedInput) {
    speedInput.value = formatInputSpeed(speed);
  }
}

function saveState(patch, { debounce = false } = {}) {
  state = { ...state, ...patch };
  updateUI();

  const syncPayload = { ...patch };

  if (patch.screenshotAction !== undefined) {
    const mode = resolveAction(patch.screenshotAction, false);
    syncPayload.screenshotAction = mode;
    syncPayload.screenshotDownload = mode === 'download';
  } else if (patch.screenshotDownload !== undefined) {
    syncPayload.screenshotAction = patch.screenshotDownload ? 'download' : 'copy';
  }

  const writeNow = () => {
    if (chrome.storage?.sync) {
      chrome.storage.sync.set(syncPayload, () => {
        chrome.storage.local?.set(syncPayload);
      });
    } else if (chrome.storage?.local) {
      chrome.storage.local.set(syncPayload);
    }
  };

  if (debounce) {
    if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(writeNow, 180);
  } else {
    writeNow();
  }
}

function sendSpeedToTab(speed) {
  if (!activeTabId || !chrome.tabs?.sendMessage) return;
  chrome.tabs.sendMessage(
    activeTabId,
    { type: 'SET_SPEED', speed, showFeedback: false, persist: false },
    () => {
      void chrome.runtime.lastError;
    }
  );
}

function applyNewSpeed(rawSpeed, { debounceStorage = false } = {}) {
  const clean = clampSpeed(rawSpeed);
  const patch = {
    speedEnabled: true,
    playbackRate: clean
  };

  if (state.rememberPerSite && activeHost) {
    patch.siteSpeeds = { ...(state.siteSpeeds || {}), [activeHost]: clean };
  }

  sendSpeedToTab(clean);
  saveState(patch, { debounce: debounceStorage });
}

async function checkTutInServerHealth() {
  const baseUrl = String(state.tutinServerUrl || DEFAULTS.tutinServerUrl).replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: controller.signal });
    setServerOnlineVisual(res.ok);
  } catch {
    setServerOnlineVisual(false);
  } finally {
    clearTimeout(timeout);
  }
}

function queryActiveTab() {
  if (!chrome.tabs?.query) return;

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!tab) return;

    activeTabId = tab.id ?? null;
    try {
      const url = new URL(tab.url || '');
      if (url.hostname) {
        activeHost = url.hostname.replace(/^www\./, '').toLowerCase();
      }
    } catch {}

    updateUI();

    if (!activeTabId) return;
    chrome.tabs.sendMessage(activeTabId, { type: 'GET_VIDEO_STATE' }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.hasVideo) {
        return;
      }
      if (resp.hostname) activeHost = resp.hostname;
      if (resp.speed !== undefined && state.speedEnabled) {
        state.playbackRate = clampSpeed(resp.speed);
        if (state.rememberPerSite && activeHost) {
          state.siteSpeeds = { ...(state.siteSpeeds || {}), [activeHost]: state.playbackRate };
        }
      }
      updateUI();
    });
  });
}

function loadState() {
  const storageArea = chrome.storage?.sync || chrome.storage?.local;
  if (!storageArea) {
    updateUI();
    queryActiveTab();
    void checkTutInServerHealth();
    return;
  }

  storageArea.get(null, (items = {}) => {
    const loaded = { ...DEFAULTS };

    for (const key of Object.keys(DEFAULTS)) {
      if (items[key] !== undefined) {
        loaded[key] = items[key];
      }
    }

    const mode = resolveAction(items.screenshotAction, items.screenshotDownload);
    loaded.screenshotAction = mode;
    loaded.screenshotDownload = mode === 'download';

    state = loaded;
    updateUI();
    queryActiveTab();
    void checkTutInServerHealth();
  });
}

// --- Event Listeners ---

switchTiles.forEach((tile) => {
  const toggle = () => {
    const key = tile.dataset.key;
    if (!key) return;
    saveState({ [key]: !state[key] });
  };

  tile.addEventListener('click', (e) => {
    if (e.target.closest('.seg, .speed-pill, .scope-btn')) return;
    toggle();
  });

  tile.addEventListener('keydown', (e) => {
    if (e.target === tile && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      toggle();
    }
  });
});

actionSegBtns.forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const action = resolveAction(btn.dataset.action, false);
    saveState({
      screenshotAction: action,
      screenshotDownload: action === 'download'
    });
  });
});

if (scopeBtn) {
  scopeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isPerSite = !state.rememberPerSite;
    const patch = { rememberPerSite: isPerSite };
    if (isPerSite && activeHost) {
      const existing = state.siteSpeeds?.[activeHost];
      if (existing === undefined) {
        patch.siteSpeeds = { ...(state.siteSpeeds || {}), [activeHost]: getEffectiveSpeed() };
      }
    }
    saveState(patch);
  });
}

if (speedPill) {
  speedPill.addEventListener('click', (e) => e.stopPropagation());
  speedPill.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    applyNewSpeed(1.0);
  });
}

speedDownBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const step = e.shiftKey ? 0.1 : (state.speedStep || 0.25);
  applyNewSpeed(getEffectiveSpeed() - step);
});

speedUpBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const step = e.shiftKey ? 0.1 : (state.speedStep || 0.25);
  applyNewSpeed(getEffectiveSpeed() + step);
});

speedInput.addEventListener('focus', () => {
  speedInput.select();
});

speedInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    e.preventDefault();
    const parsed = parseFloat(speedInput.value.trim().replace(/x$/i, ''));
    if (Number.isFinite(parsed)) {
      applyNewSpeed(parsed);
    }
    speedInput.blur();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    applyNewSpeed(getEffectiveSpeed() + (e.shiftKey ? 0.1 : 0.25));
    speedInput.value = formatInputSpeed(getEffectiveSpeed());
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    applyNewSpeed(getEffectiveSpeed() - (e.shiftKey ? 0.1 : 0.25));
    speedInput.value = formatInputSpeed(getEffectiveSpeed());
  }
});

speedInput.addEventListener('blur', () => {
  const parsed = parseFloat(speedInput.value.trim().replace(/x$/i, ''));
  if (Number.isFinite(parsed)) {
    applyNewSpeed(parsed);
  }
  speedInput.value = formatInputSpeed(getEffectiveSpeed());
});

if (openPanelBtn) {
  openPanelBtn.addEventListener('click', () => {
    if (activeTabId && chrome.sidePanel?.open) {
      try {
        chrome.sidePanel.open({ tabId: activeTabId });
      } catch {}
    } else if (chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL', tabId: activeTabId });
    }
    window.close();
  });
}

document.addEventListener('DOMContentLoaded', loadState);
