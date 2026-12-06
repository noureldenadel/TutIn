// content/player-controls.js
// TunePlay Native Player Control-Bar Integration
// Fixed-width zero-shift controls injected directly into video player bars.

window.TUNEPLAY = window.TUNEPLAY || {};

window.TUNEPLAY.playerControls = (function () {
  'use strict';

  const utils = window.TUNEPLAY.utils;

  let controlsEnabled = true;
  let speedEnabled = true;
  let screenshotEnabled = true;
  let sidePanelBtnEnabled = true;
  let sidePanelOpen = false;
  let currentSpeed = 1.0;

  const PANEL_OPEN_SVG = '<svg viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/><path d="m10 15-3-3 3-3"/></svg>';
  const PANEL_CLOSE_SVG = '<svg viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/><path d="m8 9 3 3-3 3"/></svg>';

  const instances = new Set();
  const barToInstance = new WeakMap();
  const videoToInstance = new WeakMap();

  let activePopoverInstance = null;
  let observer = null;
  let scanTimer = null;

  const ADAPTERS = [
    {
      name: 'youtube',
      playerSelector: '.html5-video-player',
      barSelector: '.ytp-right-controls',
      insert: 'prepend',
      skipPlayer: (player) =>
        player.id === 'inline-preview-player' ||
        player.classList.contains('ytp-hide-controls'),
      hostStyle: 'display:inline-flex;align-items:center;height:100%;vertical-align:top;margin-right:2px;flex-shrink:0;'
    },
    {
      name: 'twitch',
      playerSelector: '.video-player__container, .video-player, [data-a-target="video-player"]',
      barSelector: '.player-controls__right-control-group',
      insert: 'prepend',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin-right:4px;flex-shrink:0;'
    },
    {
      name: 'vimeo',
      playerSelector: '.vp-player-inner, .player, [data-player]',
      barSelector: '.vp-controls, [class*="ControlBar_module_right"], [class*="ControlBar_module_controls"]',
      beforeSelector: 'button[aria-label*="Settings"], button[aria-label*="Fullscreen"], .vp-prefs, .fullscreen',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin:0 4px;flex-shrink:0;'
    },
    {
      name: 'bilibili',
      playerSelector: '.bpx-player-container',
      barSelector: '.bpx-player-control-bottom-right',
      insert: 'prepend',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin-right:6px;flex-shrink:0;'
    },
    {
      name: 'videojs',
      playerSelector: '.video-js',
      barSelector: '.vjs-control-bar',
      beforeSelector: '.vjs-picture-in-picture-control, .vjs-fullscreen-control',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin:0 2px;flex-shrink:0;'
    },
    {
      name: 'plyr',
      playerSelector: '.plyr',
      barSelector: '.plyr__controls',
      beforeSelector: '[data-plyr="settings"], [data-plyr="pip"], [data-plyr="fullscreen"]',
      hostStyle: 'display:inline-flex;align-items:center;margin:0 2px;flex-shrink:0;'
    },
    {
      name: 'jwplayer',
      playerSelector: '.jwplayer',
      barSelector: '.jw-button-container',
      beforeSelector: '.jw-icon-settings, .jw-icon-fullscreen',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin:0 2px;flex-shrink:0;'
    },
    {
      name: 'shaka',
      playerSelector: '.shaka-video-container',
      barSelector: '.shaka-controls-button-panel',
      beforeSelector: '.shaka-overflow-menu-button, .shaka-fullscreen-button',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin:0 2px;flex-shrink:0;'
    },
    {
      name: 'mediaelement',
      playerSelector: '.mejs__container',
      barSelector: '.mejs__controls',
      beforeSelector: '.mejs__fullscreen-button',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin:0 2px;flex-shrink:0;'
    },
    {
      name: 'udemy',
      playerSelector: '[data-purpose="video-player"]',
      barSelector: '[data-purpose="video-control-bar"]',
      beforeSelector: '[data-purpose="settings-button"], [data-purpose="fullscreen-button"]',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin:0 2px;flex-shrink:0;'
    },
    {
      name: 'wistia',
      playerSelector: '.w-vulcan-v2, .w-chrome',
      barSelector: '.w-bottom-bar-right-inner',
      insert: 'prepend',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin-right:4px;flex-shrink:0;'
    },
    {
      name: 'bitmovin',
      playerSelector: '.bmpui-ui-uicontainer',
      barSelector: '.bmpui-ui-controlbar-bottom .bmpui-container-wrapper',
      beforeSelector: '.bmpui-ui-settingstogglebutton, .bmpui-ui-fullscreentogglebutton',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin:0 2px;flex-shrink:0;'
    },
    {
      name: 'media-chrome',
      playerSelector: 'media-controller',
      barSelector: 'media-control-bar',
      beforeSelector: 'media-fullscreen-button, media-pip-button',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin:0 2px;flex-shrink:0;'
    },
    {
      name: 'artplayer',
      playerSelector: '.art-video-player',
      barSelector: '.art-controls-right',
      insert: 'prepend',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin-right:4px;flex-shrink:0;'
    },
    {
      name: 'dplayer',
      playerSelector: '.dplayer',
      barSelector: '.dplayer-icons-right',
      insert: 'prepend',
      hostStyle: 'display:inline-flex;align-items:center;height:100%;margin-right:4px;flex-shrink:0;'
    }
  ];

  const NATIVE_CSS = `
    :host {
      all: initial;
      display: inline-flex;
      align-items: center;
      height: 100%;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: rgba(255, 255, 255, 0.9);
    }

    * {
      box-sizing: border-box;
      user-select: none;
    }

    .tp-bar {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      height: 28px;
      line-height: 1;
    }

    .tp-bar.hidden,
    .tp-speed-btn.hidden,
    .tp-shot-btn.hidden,
    .tp-panel-btn.hidden {
      display: none !important;
    }

    /* Strictly fixed-width buttons so neighboring player icons NEVER shift */
    .tp-btn {
      all: unset;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 26px;
      border-radius: 5px;
      color: rgba(255, 255, 255, 0.88);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      flex-shrink: 0;
      transition: color 0.12s ease, background-color 0.12s ease;
    }

    .tp-btn:hover,
    .tp-btn.open {
      color: #ffffff;
      background: rgba(255, 255, 255, 0.14);
    }

    .tp-btn:active {
      transform: scale(0.95);
    }

    .tp-btn svg {
      display: block;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
      pointer-events: none;
    }

    .tp-speed-btn {
      width: 38px;
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.01em;
    }

    .tp-speed-btn.custom {
      color: #ffffff;
      font-weight: 600;
    }

    .tp-shot-btn,
    .tp-panel-btn {
      width: 28px;
    }

    .tp-shot-btn svg,
    .tp-panel-btn svg {
      width: 15px;
      height: 15px;
      stroke-width: 2;
    }

    /* Zero-shift fixed popover anchored cleanly above the speed button */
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
  `;

  function stopBubble(e) {
    e.stopPropagation();
  }

  function closePopover(instance) {
    const target = instance || activePopoverInstance;
    if (!target) return;
    target.isPopoverOpen = false;
    target.refs.popover.classList.remove('open');
    target.refs.speedBtn.classList.remove('open');
    if (activePopoverInstance === target) {
      activePopoverInstance = null;
    }
  }

  function positionPopover(instance) {
    const rect = instance.refs.speedBtn.getBoundingClientRect();
    const popW = 144;
    const popH = instance.refs.popover.offsetHeight || 88;
    const vw = window.innerWidth || document.documentElement.clientWidth;

    const left = Math.max(8, Math.min(vw - popW - 8, rect.left + rect.width / 2 - popW / 2));
    const topAbove = rect.top - popH - 8;
    const top = topAbove >= 8 ? topAbove : rect.bottom + 8;

    instance.refs.popover.style.left = `${Math.round(left)}px`;
    instance.refs.popover.style.top = `${Math.round(top)}px`;
  }

  function openPopover(instance) {
    if (activePopoverInstance && activePopoverInstance !== instance) {
      closePopover(activePopoverInstance);
    }
    instance.isPopoverOpen = true;
    activePopoverInstance = instance;
    instance.refs.speedBtn.classList.add('open');
    instance.refs.popover.classList.add('open');
    refreshInstance(instance);
    positionPopover(instance);
  }

  function createControlInstance(video, barEl, adapter) {
    const hostEl = document.createElement('span');
    hostEl.setAttribute('data-tuneplay-native', adapter.name);
    hostEl.style.cssText = adapter.hostStyle || 'display:inline-flex;align-items:center;height:100%;flex-shrink:0;';

    const shadow = hostEl.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = NATIVE_CSS;

    const bar = document.createElement('div');
    bar.className = 'tp-bar';
    bar.innerHTML = `
      <button type="button" class="tp-btn tp-speed-btn" id="tpSpeedBtn" title="Speed • Click: menu • Scroll: adjust • Right-click: 1x">1x</button>
      <button type="button" class="tp-btn tp-panel-btn" id="tpPanelBtn" title="Open side panel (Alt+T)" aria-label="Open side panel">
        ${PANEL_OPEN_SVG}
      </button>
      <button type="button" class="tp-btn tp-shot-btn" id="tpShot" title="Screenshot (Alt+S)" aria-label="Take screenshot">
        <svg viewBox="0 0 16 16">
          <path d="M2.5 5.25A1.25 1.25 0 0 1 3.75 4h1.1l.7-1.1a.75.75 0 0 1 .63-.35h3.64a.75.75 0 0 1 .63.35l.7 1.1h1.1a1.25 1.25 0 0 1 1.25 1.25v6.5A1.25 1.25 0 0 1 12.25 13h-8.5A1.25 1.25 0 0 1 2.5 11.75v-6.5Z"/>
          <circle cx="8" cy="8.5" r="2.1"/>
        </svg>
      </button>
      <div class="tp-popover" id="tpPopover" role="dialog" aria-label="Playback speed">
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
      </div>
    `;

    shadow.appendChild(style);
    shadow.appendChild(bar);

    const refs = {
      bar,
      speedBtn: shadow.getElementById('tpSpeedBtn'),
      panelBtn: shadow.getElementById('tpPanelBtn'),
      shotBtn: shadow.getElementById('tpShot'),
      popover: shadow.getElementById('tpPopover'),
      minusBtn: shadow.getElementById('tpMinus'),
      plusBtn: shadow.getElementById('tpPlus'),
      speedInput: shadow.getElementById('tpSpeedInput'),
      presetBtns: shadow.querySelectorAll('#tpPresets button')
    };

    const instance = { hostEl, barEl, video, adapter, refs, isPopoverOpen: false };

    ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick'].forEach((evt) => {
      bar.addEventListener(evt, stopBubble);
    });

    // Scroll wheel directly on 1x button adjusts speed without opening menu or shifting icons
    refs.speedBtn.addEventListener('wheel', (e) => {
      if (!speedEnabled || !window.TUNEPLAY.speed) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 0.05 : 0.1;
      const delta = e.deltaY < 0 ? step : -step;
      window.TUNEPLAY.speed.stepSpeed(delta, {
        showFeedback: false,
        persist: true,
        targetVideo: instance.video
      });
    }, { passive: false });

    // Click 1x toggles the zero-shift popover above the button
    refs.speedBtn.addEventListener('click', (e) => {
      e.preventDefault();
      if (instance.isPopoverOpen) {
        closePopover(instance);
      } else {
        openPopover(instance);
      }
    });

    // Right-click on 1x quickly toggles 1x / last custom speed
    refs.speedBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (window.TUNEPLAY.speed) {
        window.TUNEPLAY.speed.toggleResetSpeed({
          showFeedback: false,
          persist: true,
          targetVideo: instance.video
        });
      }
    });

    refs.minusBtn.addEventListener('click', (e) => {
      e.preventDefault();
      if (!window.TUNEPLAY.speed) return;
      const state = window.TUNEPLAY.speed.getState();
      const step = e.shiftKey ? 0.1 : state.speedStep;
      window.TUNEPLAY.speed.stepSpeed(-step, {
        showFeedback: false,
        persist: true,
        targetVideo: instance.video
      });
    });

    refs.plusBtn.addEventListener('click', (e) => {
      e.preventDefault();
      if (!window.TUNEPLAY.speed) return;
      const state = window.TUNEPLAY.speed.getState();
      const step = e.shiftKey ? 0.1 : state.speedStep;
      window.TUNEPLAY.speed.stepSpeed(step, {
        showFeedback: false,
        persist: true,
        targetVideo: instance.video
      });
    });

    refs.presetBtns.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const val = parseFloat(btn.dataset.speed);
        if (window.TUNEPLAY.speed && Number.isFinite(val)) {
          window.TUNEPLAY.speed.setSpeed(val, {
            showFeedback: false,
            persist: true,
            targetVideo: instance.video
          });
        }
        closePopover(instance);
      });
    });

    const commitInput = () => {
      const raw = refs.speedInput.value.trim().replace(/x$/i, '');
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed) && window.TUNEPLAY.speed) {
        window.TUNEPLAY.speed.setSpeed(parsed, {
          showFeedback: false,
          persist: true,
          targetVideo: instance.video
        });
      } else {
        refs.speedInput.value = formatClean(currentSpeed);
      }
    };

    refs.speedInput.addEventListener('focus', () => refs.speedInput.select());
    refs.speedInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        commitInput();
        closePopover(instance);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePopover(instance);
      }
    });
    refs.speedInput.addEventListener('keyup', stopBubble);
    refs.speedInput.addEventListener('keypress', stopBubble);
    refs.speedInput.addEventListener('blur', commitInput);

    refs.panelBtn.addEventListener('click', (e) => {
      e.preventDefault();
      closePopover();
      try {
        chrome.runtime?.sendMessage?.({ type: 'TOGGLE_SIDE_PANEL' }, () => {
          void chrome.runtime.lastError;
        });
      } catch {}
    });

    refs.shotBtn.addEventListener('click', (e) => {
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
          targetVideo: instance.video
        });
      }
    });

    mountIntoBar(hostEl, barEl, adapter);
    refreshInstance(instance);

    instances.add(instance);
    barToInstance.set(barEl, instance);
    videoToInstance.set(video, instance);

    return instance;
  }

  function formatClean(speed) {
    const clean = utils.clampSpeed(speed);
    if (Number.isInteger(clean)) return String(clean);
    return clean.toFixed(2).replace(/0$/, '');
  }

  function mountIntoBar(hostEl, barEl, adapter) {
    if (adapter.beforeNode && adapter.beforeNode.parentNode === barEl) {
      barEl.insertBefore(hostEl, adapter.beforeNode);
      return;
    }

    if (adapter.beforeSelector) {
      const target = barEl.querySelector(adapter.beforeSelector);
      if (target && target.parentNode === barEl) {
        barEl.insertBefore(hostEl, target);
        return;
      }
    }

    if (adapter.insert === 'prepend' && barEl.firstChild) {
      barEl.insertBefore(hostEl, barEl.firstChild);
      return;
    }

    barEl.appendChild(hostEl);
  }

  function refreshInstance(instance) {
    const { refs } = instance;
    const showSpeed = Boolean(speedEnabled);
    const showShot = Boolean(screenshotEnabled);
    const showPanel = Boolean(sidePanelBtnEnabled);
    const showAny = Boolean(controlsEnabled) && (showSpeed || showShot || showPanel);

    refs.bar.classList.toggle('hidden', !showAny);
    instance.hostEl.style.display = showAny ? 'inline-flex' : 'none';

    refs.speedBtn.classList.toggle('hidden', !showSpeed);
    refs.panelBtn.classList.toggle('hidden', !showPanel);
    refs.panelBtn.classList.toggle('open', Boolean(sidePanelOpen));
    refs.panelBtn.innerHTML = sidePanelOpen ? PANEL_CLOSE_SVG : PANEL_OPEN_SVG;
    const panelTip = sidePanelOpen ? 'Close side panel (Alt+T)' : 'Open side panel (Alt+T)';
    refs.panelBtn.setAttribute('title', panelTip);
    refs.panelBtn.setAttribute('aria-label', panelTip);
    refs.shotBtn.classList.toggle('hidden', !showShot);

    if (!showAny || !showSpeed) {
      if (instance.isPopoverOpen) closePopover(instance);
    }

    refs.speedBtn.textContent = utils.formatSpeed(currentSpeed);
    refs.speedBtn.classList.toggle('custom', Math.abs(currentSpeed - 1.0) > 0.001);

    if (instance.hostEl.shadowRoot.activeElement !== refs.speedInput) {
      refs.speedInput.value = formatClean(currentSpeed);
    }

    refs.presetBtns.forEach((btn) => {
      const val = parseFloat(btn.dataset.speed);
      btn.classList.toggle('active', Math.abs(currentSpeed - val) < 0.005);
    });

    if (window.TUNEPLAY.screenshot) {
      const tip = window.TUNEPLAY.screenshot.getTooltipText();
      refs.shotBtn.setAttribute('title', tip);
      refs.shotBtn.setAttribute('aria-label', tip);
    }
  }

  function refreshAll() {
    cleanupDetached();
    for (const inst of instances) {
      refreshInstance(inst);
    }
  }

  function cleanupDetached() {
    for (const inst of Array.from(instances)) {
      if (!inst.barEl.isConnected || !inst.hostEl.isConnected) {
        if (activePopoverInstance === inst) activePopoverInstance = null;
        if (inst.hostEl.parentNode) {
          inst.hostEl.parentNode.removeChild(inst.hostEl);
        }
        instances.delete(inst);
      }
    }
  }

  function isBarAvailable(barEl) {
    if (!barEl || !barEl.isConnected) return false;
    const style = window.getComputedStyle(barEl);
    if (style.display === 'none') return false;
    const rect = barEl.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  function findGenericControlBar(video) {
    const vRect = video.getBoundingClientRect();
    if (vRect.width < 220 || vRect.height < 120) return null;

    let playerContainer = null;
    let node = video.parentElement;
    for (let depth = 0; depth < 7 && node; depth++) {
      if (node === document.body || node === document.documentElement) break;
      const r = node.getBoundingClientRect();
      if (r.width >= vRect.width - 10 && r.height >= vRect.height - 10 &&
          r.width <= vRect.width + 120 && r.height <= vRect.height + 120) {
        if (node.querySelector('button, [role="button"]')) {
          playerContainer = node;
        }
      }
      node = node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
    }

    if (!playerContainer) return null;

    const candidates = playerContainer.querySelectorAll('button, [role="button"]');
    let bestBtn = null;
    let bestPriority = 0;

    for (let i = 0; i < candidates.length; i++) {
      const btn = candidates[i];
      if (btn.closest('[data-tuneplay-native]')) continue;

      const bRect = btn.getBoundingClientRect();
      if (bRect.width < 14 || bRect.height < 14 || bRect.width > 90 || bRect.height > 80) continue;
      if (bRect.top < vRect.top + vRect.height * 0.5 || bRect.bottom > vRect.bottom + 36) continue;
      if (bRect.left < vRect.left + vRect.width * 0.4) continue;

      const hint = [
        btn.getAttribute('aria-label') || '',
        btn.getAttribute('title') || '',
        btn.getAttribute('data-testid') || '',
        btn.getAttribute('data-tooltip') || '',
        typeof btn.className === 'string' ? btn.className : ''
      ].join(' ').toLowerCase();

      let priority = 0;
      if (/setting|gear|quality|option|cog/.test(hint)) priority = 4;
      else if (/full\s*screen/.test(hint)) priority = 3;
      else if (/caption|subtitle|cc\b/.test(hint)) priority = 2;
      else if (/mute|volume|audio|sound/.test(hint)) priority = 1;
      else if (btn.querySelector('svg') && bRect.left >= vRect.left + vRect.width * 0.65 && bRect.top >= vRect.top + vRect.height * 0.72) {
        priority = 0.5;
      }

      if (priority > bestPriority) {
        bestPriority = priority;
        bestBtn = btn;
      }
    }

    if (!bestBtn) return null;

    let childRef = bestBtn;
    let barEl = bestBtn.parentElement;
    for (let up = 0; up < 4 && barEl && barEl !== playerContainer; up++) {
      const style = window.getComputedStyle(barEl);
      const isHorizFlex = (style.display === 'flex' || style.display === 'inline-flex') &&
        style.flexDirection.startsWith('row');
      const barRect = barEl.getBoundingClientRect();
      const btnCount = barEl.querySelectorAll('button, [role="button"]').length;

      if (isHorizFlex && btnCount >= 2 && barRect.height >= 20 && barRect.height <= 90 && barRect.width >= 50) {
        return {
          adapter: {
            name: 'generic',
            beforeNode: childRef,
            hostStyle: 'display:inline-flex;align-items:center;height:100%;margin:0 4px;flex-shrink:0;'
          },
          barEl
        };
      }

      childRef = barEl;
      barEl = barEl.parentElement;
    }

    return null;
  }

  function findAdapterForVideo(video) {
    for (const adapter of ADAPTERS) {
      const player = video.closest(adapter.playerSelector);
      if (!player) continue;
      if (adapter.skipPlayer && adapter.skipPlayer(player)) continue;

      const barEl = player.querySelector(adapter.barSelector);
      if (!isBarAvailable(barEl)) continue;

      return { adapter, barEl };
    }

    return findGenericControlBar(video);
  }

  function attachForVideo(video) {
    if (!video || !video.isConnected) return null;

    const existing = videoToInstance.get(video);
    if (existing && existing.hostEl.isConnected && existing.barEl.isConnected) {
      return existing;
    }

    const match = findAdapterForVideo(video);
    if (!match) return null;

    const { adapter, barEl } = match;
    const barExisting = barToInstance.get(barEl);
    if (barExisting && barExisting.hostEl.isConnected) {
      barExisting.video = video;
      videoToInstance.set(video, barExisting);
      return barExisting;
    }

    return createControlInstance(video, barEl, adapter);
  }

  function scanAndAttach() {
    cleanupDetached();
    const videos = utils.findAllVideos();
    for (const video of videos) {
      attachForVideo(video);
    }
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanAndAttach();
    }, 180);
  }

  function hasNativeControls(video) {
    if (!video || !video.isConnected) return false;
    const inst = attachForVideo(video);
    if (!inst || !inst.hostEl.isConnected || !isBarAvailable(inst.barEl)) return false;
    return true;
  }

  function updateSpeedDisplay(speed, enabled) {
    currentSpeed = utils.clampSpeed(speed);
    if (enabled !== undefined) speedEnabled = Boolean(enabled);
    refreshAll();
  }

  function updateScreenshotState(enabled) {
    screenshotEnabled = Boolean(enabled);
    refreshAll();
  }

  function setSidePanelOpen(open) {
    sidePanelOpen = Boolean(open);
    refreshAll();
  }

  function updateTranscriptState(_available, open) {
    if (open !== undefined) sidePanelOpen = Boolean(open);
    refreshAll();
  }

  function init(initialSettings = {}) {
    if (initialSettings.overlayEnabled !== undefined) {
      controlsEnabled = Boolean(initialSettings.overlayEnabled);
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
    if (initialSettings.sidePanelBtnEnabled !== undefined) {
      sidePanelBtnEnabled = Boolean(initialSettings.sidePanelBtnEnabled);
    }

    scanAndAttach();

    if (document.documentElement) {
      observer = new MutationObserver(scheduleScan);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    setInterval(scanAndAttach, 2000);

    // Close open popover when clicking outside, scrolling, resizing, or pressing Escape
    document.addEventListener('pointerdown', (e) => {
      if (!activePopoverInstance) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (!path.includes(activePopoverInstance.hostEl)) {
        closePopover();
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && activePopoverInstance) {
        closePopover();
      }
    }, true);

    window.addEventListener('scroll', () => closePopover(), { passive: true, capture: true });
    window.addEventListener('resize', () => closePopover(), { passive: true });

    chrome.storage?.onChanged?.addListener((changes) => {
      if (changes.overlayEnabled !== undefined) {
        controlsEnabled = Boolean(changes.overlayEnabled.newValue);
        refreshAll();
      }
      if (changes.speedEnabled !== undefined) {
        speedEnabled = Boolean(changes.speedEnabled.newValue);
        refreshAll();
      }
      if (changes.screenshotEnabled !== undefined) {
        screenshotEnabled = Boolean(changes.screenshotEnabled.newValue);
        refreshAll();
      }
      if (changes.sidePanelBtnEnabled !== undefined) {
        sidePanelBtnEnabled = Boolean(changes.sidePanelBtnEnabled.newValue);
        refreshAll();
      }
      if (changes.screenshotAction !== undefined || changes.screenshotDownload !== undefined) {
        refreshAll();
      }
    });
  }

  return {
    init,
    hasNativeControls,
    updateSpeedDisplay,
    updateScreenshotState,
    updateTranscriptState,
    setTranscriptOpen: setSidePanelOpen,
    setSidePanelOpen,
    scanAndAttach
  };
})();
