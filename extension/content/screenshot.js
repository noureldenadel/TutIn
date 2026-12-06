// content/screenshot.js
// TunePlay Universal Video Screenshot Engine (Clipboard Copy, PNG Download, & Cross-Origin Fallback)

window.TUNEPLAY = window.TUNEPLAY || {};

window.TUNEPLAY.screenshot = (function () {
  'use strict';

  const utils = window.TUNEPLAY.utils;

  let isEnabled = true;
  let actionMode = 'copy'; // 'copy' | 'download' | 'note'
  let shortcutsEnabled = true;

  function buildFilename(video) {
    const title = utils.getVideoTitle(video);
    const timestamp = utils.formatTimestamp(video ? video.currentTime : 0);
    return `${title} (${timestamp}).png`;
  }

  function showToast(message, type, video) {
    if (window.TUNEPLAY.overlay && typeof window.TUNEPLAY.overlay.showToast === 'function') {
      window.TUNEPLAY.overlay.showToast(message, type, video);
    }
  }

  function triggerShutterFlash(video) {
    if (window.TUNEPLAY.overlay && typeof window.TUNEPLAY.overlay.triggerShutterFlash === 'function') {
      window.TUNEPLAY.overlay.triggerShutterFlash(video);
    }
  }

  // Trigger file download from a Blob
  function triggerDownload(blob, filename, video) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();

    setTimeout(() => {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1500);

    showToast(`Saved: ${filename}`, 'download', video);
  }

  // Copy PNG blob directly to clipboard (falls back to download on error)
  async function copyToClipboard(blob, filename, video) {
    try {
      if (window.focus) window.focus();
      const item = new ClipboardItem({ 'image/png': blob });
      await navigator.clipboard.write([item]);
      showToast('Copied frame to clipboard! (Ctrl+V)', 'copy', video);
      return true;
    } catch (err) {
      console.warn('[TunePlay] Clipboard write failed, downloading instead:', err);
      triggerDownload(blob, filename, video);
      return false;
    }
  }

  // Primary capture: Native full-resolution video frame via offscreen <canvas>
  function captureFromVideoCanvas(video) {
    return new Promise((resolve, reject) => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        canvas.toBlob((blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('Canvas returned empty blob'));
          }
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    });
  }

  // Fallback capture: Request visible tab screenshot from background worker & crop to video bounds
  async function captureViaVisibleTab(video) {
    const rect = video.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      throw new Error('Video is not visible on screen');
    }

    // Temporarily hide overlay pill so it does not appear in the fallback capture
    const overlay = window.TUNEPLAY.overlay;
    if (overlay && typeof overlay.setTemporarilyHidden === 'function') {
      overlay.setTemporarilyHidden(true);
    }

    // Wait two animation frames so browser repaints without overlay
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    let response;
    try {
      response = await chrome.runtime.sendMessage({ type: 'CAPTURE_VISIBLE_TAB' });
    } finally {
      if (overlay && typeof overlay.setTemporarilyHidden === 'function') {
        overlay.setTemporarilyHidden(false);
      }
    }

    if (!response || !response.success || !response.dataUrl) {
      throw new Error(response?.error || 'Visible tab capture failed');
    }

    // Load tab capture and crop to the video element rectangle
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to decode tab capture'));
      image.src = response.dataUrl;
    });

    const dpr = window.devicePixelRatio || 1;
    // Compute scale factor cleanly in case browser zoom differs from devicePixelRatio
    const scaleX = img.width / (window.innerWidth || document.documentElement.clientWidth || 1);
    const scaleY = img.height / (window.innerHeight || document.documentElement.clientHeight || 1);

    // Only crop if we are in the top frame (iframe rects are relative to the iframe viewport)
    const isTopFrame = window.top === window;
    const sx = isTopFrame ? Math.max(0, Math.round(rect.left * scaleX)) : 0;
    const sy = isTopFrame ? Math.max(0, Math.round(rect.top * scaleY)) : 0;
    const sw = isTopFrame
      ? Math.min(img.width - sx, Math.round(rect.width * scaleX))
      : img.width;
    const sh = isTopFrame
      ? Math.min(img.height - sy, Math.round(rect.height * scaleY))
      : img.height;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, sw);
    canvas.height = Math.max(1, sh);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode cropped capture'));
      }, 'image/png');
    });
  }

  // Main capture entry point
  // returnDataUrl: true when called from popup or Side Panel
  async function capture({
    invertAction = false,
    targetVideo = null,
    returnDataUrl = false,
    silentToast = false
  } = {}) {
    const video = utils.findActiveVideo(targetVideo);
    if (!video) {
      if (!silentToast) showToast('No active video found', 'error');
      return { success: false, error: 'No active video found' };
    }

    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      if (!silentToast) showToast('Video is loading or frame not ready', 'error', video);
      return { success: false, error: 'Video frame not ready' };
    }

    let resolvedMode = actionMode;
    if (invertAction) {
      resolvedMode = actionMode === 'download' ? 'copy' : 'download';
    }
    const shouldDownload = resolvedMode === 'download';

    const filename = buildFilename(video);

    try {
      let blob;
      try {
        blob = await captureFromVideoCanvas(video);
      } catch (canvasErr) {
        // Cross-origin tainted canvas fallback
        console.info('[TutIn] Native canvas tainted, using visible-tab fallback:', canvasErr.message);
        blob = await captureViaVisibleTab(video);
      }

      triggerShutterFlash(video);

      if (returnDataUrl) {
        const dataUrl = await utils.blobToDataUrl(blob);
        if (!silentToast) {
          showToast(
            shouldDownload ? `Saved: ${filename}` : 'Copied frame to clipboard! (Ctrl+V)',
            shouldDownload ? 'download' : 'copy',
            video
          );
        }
        return {
          success: true,
          dataUrl,
          filename,
          currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
          action: resolvedMode
        };
      }

      if (resolvedMode === 'note') {
        const dataUrl = await utils.blobToDataUrl(blob);
        chrome.runtime?.sendMessage?.({
          type: 'SCREENSHOT_TO_NOTE',
          dataUrl,
          currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
          pageUrl: location.href,
          title: utils.getVideoTitle(video)
        });
        if (!silentToast) showToast('Sent frame to TutIn note', 'copy', video);
        return { success: true, dataUrl, filename, action: 'note' };
      }

      if (shouldDownload) {
        triggerDownload(blob, filename, video);
      } else {
        await copyToClipboard(blob, filename, video);
      }

      return { success: true, filename, action: resolvedMode };
    } catch (err) {
      console.error('[TutIn] Screenshot error:', err);
      if (!silentToast) {
        showToast('Screenshot failed: ' + (err.message || 'Unknown error'), 'error', video);
      }
      return { success: false, error: err.message || 'Capture failed' };
    }
  }

  // Keyboard shortcut: Alt+S (Shift+Alt+S to invert Copy/Save)
  function handleKeyDown(e) {
    if (!isEnabled || !shortcutsEnabled) return;
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.code !== 'KeyS') return;
    if (utils.isEditableTarget(e)) return;

    const activeVideo = utils.findActiveVideo();
    if (!activeVideo) return;

    e.preventDefault();
    e.stopPropagation();
    if (actionMode === 'note' && !e.shiftKey) {
      try {
        chrome.runtime?.sendMessage?.({ type: 'OPEN_SIDE_PANEL' }, () => {
          void chrome.runtime.lastError;
        });
      } catch {}
    }
    capture({ invertAction: e.shiftKey, targetVideo: activeVideo });
  }

  function getTooltipText() {
    if (actionMode === 'download') {
      return 'Screenshot: Save .png (Shift+Click to Copy • Alt+S)';
    }
    if (actionMode === 'note') {
      return 'Screenshot: Insert into TutIn note (Alt+S)';
    }
    return 'Screenshot: Copy to clipboard (Shift+Click to Save • Alt+S)';
  }

  function resolveActionMode(action, downloadFlag) {
    if (action === 'note') return 'note';
    if (action === 'download' || action === 'save' || downloadFlag === true) return 'download';
    return 'copy';
  }

  function loadFromSettings(settings = {}) {
    if (settings.screenshotEnabled !== undefined) {
      isEnabled = Boolean(settings.screenshotEnabled);
    }
    if (settings.screenshotAction !== undefined || settings.screenshotDownload !== undefined) {
      actionMode = resolveActionMode(settings.screenshotAction, settings.screenshotDownload);
    }
    if (settings.shortcutsEnabled !== undefined) {
      shortcutsEnabled = Boolean(settings.shortcutsEnabled);
    }

    if (window.TUNEPLAY.overlay && typeof window.TUNEPLAY.overlay.updateScreenshotState === 'function') {
      window.TUNEPLAY.overlay.updateScreenshotState(isEnabled, actionMode === 'download');
    }
  }

  function init(initialSettings) {
    loadFromSettings(initialSettings);
    document.addEventListener('keydown', handleKeyDown, true);

    chrome.storage?.onChanged?.addListener((changes) => {
      let updated = false;
      if (changes.screenshotEnabled !== undefined) {
        isEnabled = Boolean(changes.screenshotEnabled.newValue);
        updated = true;
      }
      if (changes.screenshotAction !== undefined || changes.screenshotDownload !== undefined) {
        const nextAction = changes.screenshotAction?.newValue;
        const nextDownload = changes.screenshotDownload?.newValue;
        actionMode = resolveActionMode(
          nextAction !== undefined ? nextAction : actionMode,
          nextDownload !== undefined ? Boolean(nextDownload) : actionMode === 'download'
        );
        updated = true;
      }
      if (changes.shortcutsEnabled !== undefined) {
        shortcutsEnabled = Boolean(changes.shortcutsEnabled.newValue);
      }

      if (updated && window.TUNEPLAY.overlay) {
        window.TUNEPLAY.overlay.updateScreenshotState(isEnabled, actionMode === 'download');
      }
    });
  }

  return {
    init,
    capture,
    getTooltipText,
    getState: () => ({ isEnabled, isDownloadMode: actionMode === 'download', actionMode })
  };
})();
