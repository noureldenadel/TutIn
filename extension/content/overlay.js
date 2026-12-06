// content/overlay.js
// TunePlay Minimal Shadow DOM Fallback Chip, Shutter Flash, and Toast Feedback

window.TUNEPLAY = window.TUNEPLAY || {};

window.TUNEPLAY.overlay = (function () {
  'use strict';

  const utils = window.TUNEPLAY.utils;

  let overlayEnabled = true;
  let speedEnabled = true;
  let screenshotEnabled = true;
  let screenshotDownload = false;
  let sidePanelBtnEnabled = true;
  let sidePanelOpen = false;
  let currentSpeed = 1.0;
  let temporarilyHidden = false;

  const PANEL_OPEN_SVG = '<svg viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/><path d="m10 15-3-3 3-3"/></svg>';
  const PANEL_CLOSE_SVG = '<svg viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/><path d="m8 9 3 3-3 3"/></svg>';

  let hostEl = null;
  let shadowRoot = null;
  let pillEl = null;
  let speedBtnEl = null;
  let subBtnEl = null;
  let shotBtnEl = null;
  let popoverEl = null;
  let minusBtnEl = null;
  let plusBtnEl = null;
  let speedInputEl = null;
  let presetBtns = [];
  let toastEl = null;

  let activeVideo = null;
  let isHoveringPill = false;
  let isPopoverOpen = false;
  let hideTimer = null;
  let toastTimer = null;
  let rafId = null;

  const OVERLAY_CSS = `
    :host {
      all: initial;
      position: fixed !important;
      inset: 0 !important;
      z-index: 2147483647 !important;
      pointer-events: none !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
    }

    * {
      box-sizing: border-box;
      user-select: none;
    }

    /* Compact static fallback chip — never expands or shifts icons */
    .tp-pill {
      position: fixed;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      height: 24px;
      padding: 0 3px;
      border-radius: 6px;
      background: rgba(24, 24, 27, 0.72);
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: rgba(255, 255, 255, 0.85);
      pointer-events: auto;
      opacity: 0;
      visibility: hidden;
      transition: opacity 0.16s ease, background-color 0.16s ease, color 0.16s ease;
    }

    .tp-pill.visible {
      opacity: 0.72;
      visibility: visible;
    }

    .tp-pill.visible:hover,
    .tp-pill.visible.open {
      opacity: 1;
      background: rgba(24, 24, 27, 0.94);
      color: #ffffff;
    }

    .tp-pill.hidden-force {
      opacity: 0 !important;
      visibility: hidden !important;
      pointer-events: none !important;
    }

    .tp-btn.hidden {
      display: none !important;
    }

    .tp-btn {
      all: unset;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 20px;
      border-radius: 4px;
      color: inherit;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 0.12s ease, color 0.12s ease;
    }

    .tp-btn:hover,
    .tp-btn.open {
      background: rgba(255, 255, 255, 0.14);
      color: #ffffff;
    }

    .tp-btn:active {
      transform: scale(0.95);
    }

    .tp-btn svg {
      width: 12px;
      height: 12px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
      pointer-events: none;
    }

    .tp-speed-btn {
      width: 34px;
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.01em;
    }

    .tp-speed-btn.custom {
      color: #ffffff;
      font-weight: 600;
    }

    .tp-shot-btn,
    .tp-sub-btn {
      width: 22px;
    }

    /* Anchored speed popover (zero layout shift) */
    .tp-popover {
      position: fixed;
      z-index: 2147483647;
      width: 144px;
      padding: 6px;
      border-radius: 8px;
      background: rgba(24, 24, 27, 0.94);
      border: 1px solid rgba(255, 255, 255, 0.1);
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.55);
      color: #e6e6e6;
      pointer-events: auto;
      display: none;
      flex-direction: column;
      gap: 6px;
    }

    .tp-popover.open {
      display: flex;
    }

    .tp-pop-row {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .tp-pop-step {
      all: unset;
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      border-radius: 5px;
      background: rgba(255, 255, 255, 0.08);
      color: #e6e6e6;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 0.12s ease;
    }

    .tp-pop-step:hover {
      background: rgba(255, 255, 255, 0.18);
    }

    .tp-pop-step svg {
      width: 12px;
      height: 12px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
    }

    .tp-pop-input-wrap {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      height: 24px;
      border-radius: 5px;
      background: rgba(0, 0, 0, 0.45);
      border: 1px solid rgba(255, 255, 255, 0.1);
      padding: 0 4px;
      cursor: text;
    }

    .tp-pop-input-wrap:focus-within {
      border-color: rgba(255, 255, 255, 0.35);
    }

    .tp-pop-input {
      width: 40px;
      border: none;
      outline: none;
      background: transparent;
      color: #ffffff;
      font: 600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-variant-numeric: tabular-nums;
      text-align: right;
      user-select: text;
    }

    .tp-pop-unit {
      font-size: 10.5px;
      color: #888;
      margin-left: 1px;
    }

    .tp-pop-presets {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 3px;
    }

    .tp-pop-presets button {
      all: unset;
      display: grid;
      place-items: center;
      height: 22px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      color: #a8a8a8;
      background: rgba(255, 255, 255, 0.04);
      cursor: pointer;
      transition: background-color 0.12s ease, color 0.12s ease;
    }

    .tp-pop-presets button:hover {
      background: rgba(255, 255, 255, 0.14);
      color: #ffffff;
    }

    .tp-pop-presets button.active {
      background: rgba(255, 255, 255, 0.22);
      color: #ffffff;
    }

    /* Shutter flash positioned directly over the video frame */
    .tp-shutter-flash {
      position: fixed;
      background-color: rgba(255, 255, 255, 0.5);
      pointer-events: none;
      animation: tp-flash 0.2s cubic-bezier(0, 0, 0.2, 1) forwards;
    }

    @keyframes tp-flash {
      0% { opacity: 0.8; }
      100% { opacity: 0; }
    }

    /* Minimal feedback toast */
    .tp-toast {
      position: fixed;
      transform: translateX(-50%) translateY(6px);
      background: rgba(24, 24, 27, 0.94);
      color: #eaeaea;
      border: 1px solid rgba(255, 255, 255, 0.1);
      padding: 5px 11px;
      border-radius: 7px;
      font-size: 11.5px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      pointer-events: none;
      opacity: 0;
      white-space: nowrap;
      max-width: 85vw;
      overflow: hidden;
      text-overflow: ellipsis;
      transition: opacity 0.15s ease, transform 0.15s ease;
    }

    .tp-toast.show {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }

    .tp-toast-icon {
      width: 13px;
      height: 13px;
      flex-shrink: 0;
    }

    .tp-toast-icon.copy { color: #d4d4d4; }
    .tp-toast-icon.download { color: #3ecf6e; }
    .tp-toast-icon.speed { color: #d4d4d4; }
    .tp-toast-icon.error { color: #ff5a52; }
  `;

  function formatClean(speed) {
    const clean = utils.clampSpeed(speed);
    if (Number.isInteger(clean)) return String(clean);
    return clean.toFixed(2).replace(/0$/, '');
  }

  function getMountContainer() {
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    if (fs && fs.tagName !== 'VIDEO' && fs.tagName !== 'IFRAME') {
      return fs;
    }
    return document.documentElement || document.body;
  }

  function ensureMounted() {
    const container = getMountContainer();
    if (!container) return false;

    if (!hostEl) {
      hostEl = document.createElement('div');
      hostEl.id = 'tuneplay-overlay-host';
      shadowRoot = hostEl.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = OVERLAY_CSS;
      shadowRoot.appendChild(style);

      pillEl = document.createElement('div');
      pillEl.className = 'tp-pill';
      pillEl.innerHTML = `
        <button type="button" class="tp-btn tp-speed-btn" id="tpSpeedBtn" title="Speed • Click: menu • Scroll: adjust • Right-click: 1x">1x</button>
        <button type="button" class="tp-btn tp-sub-btn" id="tpSub" title="Open side panel (Alt+T)" aria-label="Open side panel">
          ${PANEL_OPEN_SVG}
        </button>
        <button type="button" class="tp-btn tp-shot-btn" id="tpShot" title="Screenshot (Alt+S)" aria-label="Take screenshot">
          <svg viewBox="0 0 16 16">
            <path d="M2.5 5.25A1.25 1.25 0 0 1 3.75 4h1.1l.7-1.1a.75.75 0 0 1 .63-.35h3.64a.75.75 0 0 1 .63.35l.7 1.1h1.1a1.25 1.25 0 0 1 1.25 1.25v6.5A1.25 1.25 0 0 1 12.25 13h-8.5A1.25 1.25 0 0 1 2.5 11.75v-6.5Z"/>
            <circle cx="8" cy="8.5" r="2.1"/>
          </svg>
        </button>
      `;

      popoverEl = document.createElement('div');
      popoverEl.className = 'tp-popover';
      popoverEl.setAttribute('role', 'dialog');
      popoverEl.setAttribute('aria-label', 'Playback speed');
      popoverEl.innerHTML = `
        <div class="tp-pop-row">
          <button type="button" class="tp-pop-step" id="tpMinus" title="Slower (-0.25x, Shift: -0.1x)" aria-label="Decrease speed">
            <svg viewBox="0 0 16 16"><path d="M3.5 8h9"/></svg>
          </button>
          <label class="tp-pop-input-wrap" title="Custom speed (0.1x – 16x)">
            <input type="text" inputmode="decimal" class="tp-pop-input" id="tpSpeedInput" aria-label="Custom speed" />
            <span class="tp-pop-unit">x</span>
          </label>
          <button type="button" class="tp-pop-step" id="tpPlus" title="Faster (+0.25x, Shift: +0.1x)" aria-label="Increase speed">
            <svg viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9"/></svg>
          </button>
        </div>
        <div class="tp-pop-presets" id="tpPresets">
          <button type="button" data-speed="0.5">0.5x</button>
          <button type="button" data-speed="1">1x</button>
          <button type="button" data-speed="1.25">1.25x</button>
          <button type="button" data-speed="1.5">1.5x</button>
          <button type="button" data-speed="2">2x</button>
          <button type="button" data-speed="3">3x</button>
        </div>
      `;

      toastEl = document.createElement('div');
      toastEl.className = 'tp-toast';

      shadowRoot.appendChild(pillEl);
      shadowRoot.appendChild(popoverEl);
      shadowRoot.appendChild(toastEl);

      speedBtnEl = shadowRoot.getElementById('tpSpeedBtn');
      subBtnEl = shadowRoot.getElementById('tpSub');
      shotBtnEl = shadowRoot.getElementById('tpShot');
      minusBtnEl = shadowRoot.getElementById('tpMinus');
      plusBtnEl = shadowRoot.getElementById('tpPlus');
      speedInputEl = shadowRoot.getElementById('tpSpeedInput');
      presetBtns = Array.from(shadowRoot.querySelectorAll('#tpPresets button'));

      bindPillEvents();
    }

    if (hostEl.parentNode !== container) {
      container.appendChild(hostEl);
    }

    return true;
  }

  function stopBubble(e) {
    e.stopPropagation();
  }

  function closePopover() {
    if (!isPopoverOpen) return;
    isPopoverOpen = false;
    popoverEl?.classList.remove('open');
    pillEl?.classList.remove('open');
    speedBtnEl?.classList.remove('open');
    if (!isHoveringPill) scheduleHide(900);
  }

  function positionPopover() {
    if (!pillEl || !popoverEl) return;
    const rect = pillEl.getBoundingClientRect();
    const popW = 144;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const left = Math.max(8, Math.min(vw - popW - 8, rect.right - popW));
    const top = rect.bottom + 6;
    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
  }

  function openPopover() {
    isPopoverOpen = true;
    clearHideTimer();
    pillEl.classList.add('open');
    speedBtnEl.classList.add('open');
    popoverEl.classList.add('open');
    refreshPillContent();
    positionPopover();
  }

  function bindPillEvents() {
    [pillEl, popoverEl].forEach((el) => {
      ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick'].forEach((evt) => {
        el.addEventListener(evt, stopBubble);
      });
      el.addEventListener('mouseenter', () => {
        isHoveringPill = true;
        clearHideTimer();
      });
      el.addEventListener('mouseleave', () => {
        isHoveringPill = false;
        if (!isPopoverOpen) scheduleHide(900);
      });
    });

    speedBtnEl.addEventListener('wheel', (e) => {
      if (!speedEnabled || !window.TUNEPLAY.speed) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 0.05 : 0.1;
      const delta = e.deltaY < 0 ? step : -step;
      window.TUNEPLAY.speed.stepSpeed(delta, {
        showFeedback: false,
        persist: true,
        targetVideo: activeVideo
      });
    }, { passive: false });

    speedBtnEl.addEventListener('click', (e) => {
      e.preventDefault();
      if (isPopoverOpen) closePopover();
      else openPopover();
    });

    speedBtnEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (window.TUNEPLAY.speed) {
        window.TUNEPLAY.speed.toggleResetSpeed({
          showFeedback: false,
          persist: true,
          targetVideo: activeVideo
        });
      }
    });

    minusBtnEl.addEventListener('click', (e) => {
      e.preventDefault();
      if (!window.TUNEPLAY.speed) return;
      const state = window.TUNEPLAY.speed.getState();
      const step = e.shiftKey ? 0.1 : state.speedStep;
      window.TUNEPLAY.speed.stepSpeed(-step, {
        showFeedback: false,
        persist: true,
        targetVideo: activeVideo
      });
    });

    plusBtnEl.addEventListener('click', (e) => {
      e.preventDefault();
      if (!window.TUNEPLAY.speed) return;
      const state = window.TUNEPLAY.speed.getState();
      const step = e.shiftKey ? 0.1 : state.speedStep;
      window.TUNEPLAY.speed.stepSpeed(step, {
        showFeedback: false,
        persist: true,
        targetVideo: activeVideo
      });
    });

    presetBtns.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const val = parseFloat(btn.dataset.speed);
        if (window.TUNEPLAY.speed && Number.isFinite(val)) {
          window.TUNEPLAY.speed.setSpeed(val, {
            showFeedback: false,
            persist: true,
            targetVideo: activeVideo
          });
        }
        closePopover();
      });
    });

    const commitInput = () => {
      const raw = speedInputEl.value.trim().replace(/x$/i, '');
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed) && window.TUNEPLAY.speed) {
        window.TUNEPLAY.speed.setSpeed(parsed, {
          showFeedback: false,
          persist: true,
          targetVideo: activeVideo
        });
      } else {
        speedInputEl.value = formatClean(currentSpeed);
      }
    };

    speedInputEl.addEventListener('focus', () => speedInputEl.select());
    speedInputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        commitInput();
        closePopover();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePopover();
      }
    });
    speedInputEl.addEventListener('keyup', stopBubble);
    speedInputEl.addEventListener('keypress', stopBubble);
    speedInputEl.addEventListener('blur', commitInput);

    subBtnEl.addEventListener('click', (e) => {
      e.preventDefault();
      closePopover();
      try {
        chrome.runtime?.sendMessage?.({ type: 'TOGGLE_SIDE_PANEL' }, () => {
          void chrome.runtime.lastError;
        });
      } catch {}
    });

    shotBtnEl.addEventListener('click', (e) => {
      e.preventDefault();
      closePopover();
      const shotState = window.TUNEPLAY.screenshot?.getState?.();
      if (shotState?.actionMode === 'note' && !(e.shiftKey || e.altKey)) {
        try {
          chrome.runtime?.sendMessage?.({ type: 'OPEN_SIDE_PANEL' }, () => {
            void chrome.runtime.lastError;
          });
        } catch {}
      }
      if (window.TUNEPLAY.screenshot) {
        window.TUNEPLAY.screenshot.capture({
          invertAction: e.shiftKey || e.altKey,
          targetVideo: activeVideo
        });
      }
    });
  }

  function refreshPillContent() {
    if (!ensureMounted()) return;

    const showSpeed = Boolean(speedEnabled);
    const showShot = Boolean(screenshotEnabled);
    const showSub = Boolean(sidePanelBtnEnabled);

    speedBtnEl.classList.toggle('hidden', !showSpeed);
    subBtnEl.classList.toggle('hidden', !showSub);
    subBtnEl.classList.toggle('open', Boolean(sidePanelOpen));
    subBtnEl.innerHTML = sidePanelOpen ? PANEL_CLOSE_SVG : PANEL_OPEN_SVG;
    const panelTip = sidePanelOpen ? 'Close side panel (Alt+T)' : 'Open side panel (Alt+T)';
    subBtnEl.setAttribute('title', panelTip);
    subBtnEl.setAttribute('aria-label', panelTip);
    shotBtnEl.classList.toggle('hidden', !showShot);

    if (!showSpeed && isPopoverOpen) closePopover();

    speedBtnEl.textContent = utils.formatSpeed(currentSpeed);
    speedBtnEl.classList.toggle('custom', Math.abs(currentSpeed - 1.0) > 0.001);

    if (shadowRoot.activeElement !== speedInputEl) {
      speedInputEl.value = formatClean(currentSpeed);
    }

    presetBtns.forEach((btn) => {
      const val = parseFloat(btn.dataset.speed);
      btn.classList.toggle('active', Math.abs(currentSpeed - val) < 0.005);
    });

    if (window.TUNEPLAY.screenshot) {
      const tip = window.TUNEPLAY.screenshot.getTooltipText();
      shotBtnEl.setAttribute('title', tip);
      shotBtnEl.setAttribute('aria-label', tip);
    }

    if (!overlayEnabled || (!showSpeed && !showShot && !showSub)) {
      hidePill();
    }
  }

  function positionPill(video) {
    if (!pillEl || !video || !video.isConnected) {
      hidePill();
      return false;
    }

    const rect = video.getBoundingClientRect();
    if (rect.width < 160 || rect.height < 100) {
      hidePill();
      return false;
    }

    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;

    if (rect.bottom < 20 || rect.top > vh - 20 || rect.right < 20 || rect.left > vw - 20) {
      hidePill();
      return false;
    }

    const pad = 10;
    const top = Math.max(8, Math.min(vh - 36, rect.top + pad));
    const right = Math.max(8, Math.min(vw - 44, (vw - rect.right) + pad));

    pillEl.style.top = `${Math.round(top)}px`;
    pillEl.style.right = `${Math.round(right)}px`;
    pillEl.style.left = 'auto';

    if (isPopoverOpen) positionPopover();
    return true;
  }

  function clearHideTimer() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function scheduleHide(delay = 1400) {
    clearHideTimer();
    hideTimer = setTimeout(() => {
      if (!isHoveringPill && !isPopoverOpen) {
        hidePill();
      }
    }, delay);
  }

  function showPillForVideo(video) {
    if (!overlayEnabled || temporarilyHidden) return;
    if (!speedEnabled && !screenshotEnabled && !sidePanelBtnEnabled) return;
    if (window.TUNEPLAY.playerControls && window.TUNEPLAY.playerControls.hasNativeControls(video)) {
      hidePill();
      return;
    }
    if (!ensureMounted()) return;

    activeVideo = video;
    refreshPillContent();
    if (positionPill(video)) {
      pillEl.classList.add('visible');
      scheduleHide();
    }
  }

  function hidePill() {
    clearHideTimer();
    closePopover();
    if (pillEl) {
      pillEl.classList.remove('visible');
    }
  }

  function findVideoAtPoint(x, y) {
    const videos = utils.findAllVideos();
    let best = null;
    let bestArea = Infinity;

    for (const v of videos) {
      const rect = v.getBoundingClientRect();
      if (rect.width < 160 || rect.height < 100) continue;
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        const area = rect.width * rect.height;
        if (area < bestArea) {
          bestArea = area;
          best = v;
        }
      }
    }
    return best;
  }

  function handlePointerMove(e) {
    if (!overlayEnabled || temporarilyHidden) return;
    if (!speedEnabled && !screenshotEnabled && !sidePanelBtnEnabled) return;
    if (isHoveringPill || isPopoverOpen) return;

    if (rafId) return;
    const clientX = e.clientX;
    const clientY = e.clientY;

    rafId = requestAnimationFrame(() => {
      rafId = null;
      const video = findVideoAtPoint(clientX, clientY);
      if (video) {
        showPillForVideo(video);
      } else if (pillEl && pillEl.classList.contains('visible')) {
        scheduleHide(350);
      }
    });
  }

  function triggerShutterFlash(video) {
    if (!ensureMounted()) return;
    const target = video || activeVideo || utils.findActiveVideo();
    if (!target) return;

    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const flash = document.createElement('div');
    flash.className = 'tp-shutter-flash';
    flash.style.top = `${Math.round(rect.top)}px`;
    flash.style.left = `${Math.round(rect.left)}px`;
    flash.style.width = `${Math.round(rect.width)}px`;
    flash.style.height = `${Math.round(rect.height)}px`;
    shadowRoot.appendChild(flash);

    setTimeout(() => {
      if (flash.parentNode) flash.parentNode.removeChild(flash);
    }, 240);
  }

  function showToast(message, type = 'copy', video = null) {
    if (!ensureMounted()) return;

    const target = video || activeVideo || utils.findActiveVideo();
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;

    let centerX = vw / 2;
    let bottomY = vh - 64;

    if (target) {
      const rect = target.getBoundingClientRect();
      if (rect.width > 80 && rect.height > 80) {
        centerX = Math.max(120, Math.min(vw - 120, rect.left + rect.width / 2));
        const desiredY = rect.bottom - 54;
        bottomY = Math.max(40, Math.min(vh - 44, desiredY));
      }
    }

    let iconSvg = '';
    if (type === 'copy') {
      iconSvg = `<svg class="tp-toast-icon copy" viewBox="0 0 24 24" fill="currentColor"><path d="M19 2h-14c-1.1 0-2 .9-2 2v14h2v-14h14v-2zm3 4h-14c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2v-14c0-1.1-.9-2-2-2zm-2 16h-10v-12h10v12zm-3-8l-3.5 3.5-1.5-1.5-1.4 1.4 2.9 2.9 4.9-4.9-1.4-1.4z"/></svg>`;
    } else if (type === 'download') {
      iconSvg = `<svg class="tp-toast-icon download" viewBox="0 0 24 24" fill="currentColor"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>`;
    } else if (type === 'speed') {
      iconSvg = `<svg class="tp-toast-icon speed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.636 19.364a9 9 0 1 1 12.728 0"/><path d="M16 9l-4 4"/><circle cx="12" cy="13" r="1.5" fill="currentColor"/></svg>`;
    } else {
      iconSvg = `<svg class="tp-toast-icon error" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>`;
    }

    toastEl.style.left = `${Math.round(centerX)}px`;
    toastEl.style.top = `${Math.round(bottomY)}px`;
    toastEl.innerHTML = `${iconSvg}<span></span>`;
    toastEl.querySelector('span').textContent = message;

    toastEl.classList.remove('show');
    void toastEl.offsetWidth;
    toastEl.classList.add('show');

    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('show');
    }, 1900);
  }

  function setTemporarilyHidden(hidden) {
    temporarilyHidden = Boolean(hidden);
    if (pillEl) {
      pillEl.classList.toggle('hidden-force', temporarilyHidden);
    }
    if (temporarilyHidden) closePopover();
  }

  function updateSpeedDisplay(speed, enabled) {
    currentSpeed = utils.clampSpeed(speed);
    if (enabled !== undefined) speedEnabled = Boolean(enabled);
    refreshPillContent();
    if (window.TUNEPLAY.playerControls) {
      window.TUNEPLAY.playerControls.updateSpeedDisplay(currentSpeed, speedEnabled);
    }
  }

  function updateScreenshotState(enabled, downloadMode) {
    screenshotEnabled = Boolean(enabled);
    screenshotDownload = Boolean(downloadMode);
    refreshPillContent();
    if (window.TUNEPLAY.playerControls) {
      window.TUNEPLAY.playerControls.updateScreenshotState(screenshotEnabled);
    }
  }

  function setSidePanelOpen(open) {
    sidePanelOpen = Boolean(open);
    refreshPillContent();
  }

  function updateTranscriptState(_available, open) {
    if (open !== undefined) sidePanelOpen = Boolean(open);
    refreshPillContent();
  }

  function init(initialSettings = {}) {
    if (initialSettings.overlayEnabled !== undefined) {
      overlayEnabled = Boolean(initialSettings.overlayEnabled);
    }
    if (initialSettings.speedEnabled !== undefined) {
      speedEnabled = Boolean(initialSettings.speedEnabled);
    }
    if (initialSettings.playbackRate !== undefined) {
      currentSpeed = utils.clampSpeed(initialSettings.playbackRate);
    }
    if (initialSettings.screenshotEnabled !== undefined) {
      screenshotEnabled = Boolean(initialSettings.screenshotEnabled);
    }
    if (initialSettings.screenshotDownload !== undefined) {
      screenshotDownload = Boolean(initialSettings.screenshotDownload);
    }
    if (initialSettings.sidePanelBtnEnabled !== undefined) {
      sidePanelBtnEnabled = Boolean(initialSettings.sidePanelBtnEnabled);
    }

    document.addEventListener('pointermove', handlePointerMove, { passive: true });
    document.addEventListener('mouseleave', () => {
      if (!isHoveringPill && !isPopoverOpen) hidePill();
    });

    document.addEventListener('pointerdown', (e) => {
      if (!isPopoverOpen) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (!path.includes(hostEl)) {
        closePopover();
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isPopoverOpen) {
        closePopover();
      }
    }, true);

    const repositionIfVisible = () => {
      if (pillEl && pillEl.classList.contains('visible') && activeVideo) {
        positionPill(activeVideo);
      }
    };

    window.addEventListener('scroll', repositionIfVisible, { passive: true, capture: true });
    window.addEventListener('resize', repositionIfVisible, { passive: true });

    ['fullscreenchange', 'webkitfullscreenchange'].forEach((evt) => {
      document.addEventListener(evt, () => {
        ensureMounted();
        setTimeout(repositionIfVisible, 60);
      });
    });

    chrome.storage?.onChanged?.addListener((changes) => {
      if (changes.overlayEnabled !== undefined) {
        overlayEnabled = Boolean(changes.overlayEnabled.newValue);
        if (!overlayEnabled) hidePill();
        else refreshPillContent();
      }
      if (changes.speedEnabled !== undefined) {
        speedEnabled = Boolean(changes.speedEnabled.newValue);
        refreshPillContent();
      }
      if (changes.screenshotEnabled !== undefined) {
        screenshotEnabled = Boolean(changes.screenshotEnabled.newValue);
        refreshPillContent();
      }
      if (changes.sidePanelBtnEnabled !== undefined) {
        sidePanelBtnEnabled = Boolean(changes.sidePanelBtnEnabled.newValue);
        refreshPillContent();
      }
      if (changes.screenshotAction !== undefined || changes.screenshotDownload !== undefined) {
        refreshPillContent();
      }
    });
  }

  return {
    init,
    updateSpeedDisplay,
    updateScreenshotState,
    updateTranscriptState,
    setTranscriptOpen: setSidePanelOpen,
    setSidePanelOpen,
    showToast,
    triggerShutterFlash,
    setTemporarilyHidden
  };
})();
