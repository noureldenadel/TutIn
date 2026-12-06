import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { CanvasDotGridHandle } from "@/components/canvas/canvas-dot-grid";
import type { CanvasEdgesHandle } from "@/components/canvas/canvas-edges";
import type { CanvasViewport } from "@/lib/course-canvas";

export interface UseCanvasCameraOptions {
  viewportRef: RefObject<HTMLDivElement | null>;
  worldStageRef: RefObject<HTMLDivElement | null>;
  dotGridRef?: RefObject<CanvasDotGridHandle | null> | undefined;
  edgesLayerRef?: RefObject<CanvasEdgesHandle | null> | undefined;
  zoomTextRef?: RefObject<HTMLElement | null> | undefined;
  initialViewport: CanvasViewport;
  minZoom: number;
  maxZoom: number;
  onFrame?: ((viewport: CanvasViewport) => void) | undefined;
  onSettle?: ((viewport: CanvasViewport) => void) | undefined;
}

export interface CameraActionOptions {
  animate?: boolean | undefined;
  profile?: "wheel" | "pinch" | "programmatic" | "instant" | undefined;
}

export interface CanvasCameraController {
  getViewport: () => CanvasViewport;
  getTargetViewport: () => CanvasViewport;
  isPhysicalCtrlOrMetaPressed: () => boolean;
  screenToWorld: (clientX: number, clientY: number) => { x: number; y: number };
  setImmediateViewport: (viewport: CanvasViewport) => void;
  setActiveGesture: (active: boolean) => void;
  panBy: (dx: number, dy: number, opts?: CameraActionOptions) => void;
  panTo: (x: number, y: number, opts?: CameraActionOptions) => void;
  zoomAtScreenPoint: (
    clientX: number,
    clientY: number,
    nextZoom: number,
    opts?: CameraActionOptions,
  ) => void;
  zoomByFactorAtScreenPoint: (
    clientX: number,
    clientY: number,
    factor: number,
    opts?: CameraActionOptions,
  ) => void;
  flyToViewport: (viewport: CanvasViewport, opts?: CameraActionOptions) => void;
  handleZoomWheel: (e: WheelEvent, fallbackSize?: { width: number; height: number }) => void;
}

const SETTLE_IDLE_MS = 115;
const LOG_ZOOM_EPSILON = 0.00025;
const PAN_EPSILON = 0.25;

// Rate constants (s^-1) for frame-rate-independent exponential damping across 60/120/240Hz
const SMOOTH_SPEED: Record<"wheel" | "pinch" | "programmatic", number> = {
  wheel: 18,
  pinch: 42,
  programmatic: 14,
};

export function normalizeCanvasWheelDelta(
  delta: number,
  deltaMode: number,
  pageSize: number,
): number {
  if (deltaMode === WheelEvent.DOM_DELTA_LINE) return delta * 33;
  if (deltaMode === WheelEvent.DOM_DELTA_PAGE) return delta * (pageSize || 800);
  return delta;
}

export function isDiscreteMouseWheelEvent(e: WheelEvent): boolean {
  if (e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return true;
  return Math.abs(e.deltaY) >= 48 && Number.isInteger(e.deltaY) && Number.isInteger(e.deltaX);
}

export function useCanvasCamera({
  viewportRef,
  worldStageRef,
  dotGridRef,
  edgesLayerRef,
  zoomTextRef,
  initialViewport,
  minZoom,
  maxZoom,
  onFrame,
  onSettle,
}: UseCanvasCameraOptions): CanvasCameraController {
  const currentRef = useRef<CanvasViewport>({ ...initialViewport });
  const targetRef = useRef<CanvasViewport>({ ...initialViewport });
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef(0);
  const settleTimerRef = useRef<number | null>(null);
  const activeProfileRef = useRef<"wheel" | "pinch" | "programmatic">("wheel");
  const activeGestureRef = useRef(false);
  const isInteractingDomRef = useRef(false);
  const physicalCtrlRef = useRef(false);
  const physicalMetaRef = useRef(false);
  const rectCacheRef = useRef<{ rect: DOMRect; expiresAt: number } | null>(null);

  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  const onSettleRef = useRef(onSettle);
  onSettleRef.current = onSettle;
  const boundsRef = useRef({ minZoom, maxZoom });
  boundsRef.current = { minZoom, maxZoom };

  const clampZoom = useCallback((z: number) => {
    const { minZoom: minZ, maxZoom: maxZ } = boundsRef.current;
    return Math.max(minZ, Math.min(maxZ, z));
  }, []);

  const getViewportRect = useCallback((): DOMRect | null => {
    const el = viewportRef.current;
    if (!el) return null;
    const now = performance.now();
    const cached = rectCacheRef.current;
    if (cached && now < cached.expiresAt) {
      return cached.rect;
    }
    const rect = el.getBoundingClientRect();
    rectCacheRef.current = { rect, expiresAt: now + 120 };
    return rect;
  }, [viewportRef]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      rectCacheRef.current = null;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewportRef]);

  // Track physical Control/Meta keys separately from browser-synthesized trackpad pinch `e.ctrlKey`
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Control") physicalCtrlRef.current = true;
      if (e.key === "Meta") physicalMetaRef.current = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control") physicalCtrlRef.current = false;
      if (e.key === "Meta") physicalMetaRef.current = false;
    };
    const onPointerModifierSync = (e: PointerEvent) => {
      physicalCtrlRef.current = e.ctrlKey;
      physicalMetaRef.current = e.metaKey;
    };
    const clearModifiers = () => {
      physicalCtrlRef.current = false;
      physicalMetaRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointermove", onPointerModifierSync, true);
    window.addEventListener("pointerdown", onPointerModifierSync, true);
    window.addEventListener("blur", clearModifiers);
    document.addEventListener("visibilitychange", clearModifiers);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointermove", onPointerModifierSync, true);
      window.removeEventListener("pointerdown", onPointerModifierSync, true);
      window.removeEventListener("blur", clearModifiers);
      document.removeEventListener("visibilitychange", clearModifiers);
    };
  }, []);

  const applyDomFrame = useCallback(
    (vp: CanvasViewport, commitLayoutVars: boolean) => {
      const worldEl = worldStageRef.current;
      if (worldEl) {
        worldEl.style.transform = `translate3d(${vp.x}px, ${vp.y}px, 0) scale(${vp.zoom})`;
        if (commitLayoutVars) {
          worldEl.style.setProperty("--canvas-zoom", String(vp.zoom));
        }
      }

      dotGridRef?.current?.draw(vp.x, vp.y, vp.zoom);
      edgesLayerRef?.current?.setZoom(vp.zoom);
      onFrameRef.current?.(vp);
      if (zoomTextRef?.current) {
        zoomTextRef.current.textContent = `${Math.round(vp.zoom * 100)}%`;
      }
    },
    [dotGridRef, edgesLayerRef, worldStageRef, zoomTextRef],
  );

  const setInteractingDom = useCallback(
    (interacting: boolean) => {
      if (isInteractingDomRef.current === interacting) return;
      isInteractingDomRef.current = interacting;
      const worldEl = worldStageRef.current;
      const vpEl = viewportRef.current;
      if (worldEl) {
        worldEl.style.willChange = interacting ? "transform" : "auto";
      }
      if (vpEl) {
        if (interacting) vpEl.dataset["cameraMoving"] = "true";
        else delete vpEl.dataset["cameraMoving"];
      }
    },
    [viewportRef, worldStageRef],
  );

  const finalizeSettle = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (activeGestureRef.current) return;
    setInteractingDom(false);
    const settled = { ...targetRef.current };
    currentRef.current = settled;
    applyDomFrame(settled, true);
    onSettleRef.current?.(settled);
  }, [applyDomFrame, setInteractingDom]);

  const scheduleSettle = useCallback(
    (delayMs = SETTLE_IDLE_MS) => {
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        if (rafIdRef.current === null) {
          finalizeSettle();
        }
      }, delayMs);
    },
    [finalizeSettle],
  );

  const stepAnimation = useCallback(
    (now: number) => {
      rafIdRef.current = null;
      const prevTime = lastFrameTimeRef.current || now;
      lastFrameTimeRef.current = now;
      const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000));

      const cur = currentRef.current;
      const tar = targetRef.current;

      const curLogZ = Math.log(cur.zoom);
      const tarLogZ = Math.log(tar.zoom);
      const logDiff = tarLogZ - curLogZ;
      const posDiff = Math.hypot(tar.x - cur.x, tar.y - cur.y);

      if (
        reducedMotionRef.current ||
        (Math.abs(logDiff) <= LOG_ZOOM_EPSILON && posDiff <= PAN_EPSILON)
      ) {
        const snapped = { ...tar };
        currentRef.current = snapped;
        applyDomFrame(snapped, false);
        lastFrameTimeRef.current = 0;
        if (!activeGestureRef.current) {
          scheduleSettle(SETTLE_IDLE_MS);
        }
        return;
      }

      const speed = SMOOTH_SPEED[activeProfileRef.current];
      const alpha = 1 - Math.exp(-speed * dt);

      let nextZoom: number;
      let nextX: number;
      let nextY: number;

      if (Math.abs(logDiff) > LOG_ZOOM_EPSILON) {
        nextZoom = Math.exp(curLogZ + logDiff * alpha);
        const zoomSpan = tar.zoom - cur.zoom;
        // Scale-consistent translation locks the cursor's world coordinate with zero drift
        const posAlpha = Math.abs(zoomSpan) > 1e-6 ? (nextZoom - cur.zoom) / zoomSpan : alpha;
        nextX = cur.x + (tar.x - cur.x) * posAlpha;
        nextY = cur.y + (tar.y - cur.y) * posAlpha;
      } else {
        nextZoom = tar.zoom;
        nextX = cur.x + (tar.x - cur.x) * alpha;
        nextY = cur.y + (tar.y - cur.y) * alpha;
      }

      const nextVp = { x: nextX, y: nextY, zoom: nextZoom };
      currentRef.current = nextVp;
      applyDomFrame(nextVp, false);

      rafIdRef.current = requestAnimationFrame(stepAnimation);
    },
    [applyDomFrame, scheduleSettle],
  );

  const ensureLoopRunning = useCallback(() => {
    setInteractingDom(true);
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (rafIdRef.current === null) {
      lastFrameTimeRef.current = performance.now();
      rafIdRef.current = requestAnimationFrame(stepAnimation);
    }
  }, [setInteractingDom, stepAnimation]);

  // Apply initial DOM state synchronously before paint
  useLayoutEffect(() => {
    applyDomFrame(currentRef.current, true);
  }, [applyDomFrame]);

  const reducedMotionRef = useRef(
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = mql.matches;
    const onChange = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
    };
    mql.addEventListener("change", onChange);
    return () => {
      mql.removeEventListener("change", onChange);
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };
  }, []);

  const setImmediateViewport = useCallback(
    (vp: CanvasViewport) => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      const next = { x: vp.x, y: vp.y, zoom: clampZoom(vp.zoom) };
      currentRef.current = next;
      targetRef.current = next;
      setInteractingDom(false);
      applyDomFrame(next, true);
    },
    [applyDomFrame, clampZoom, setInteractingDom],
  );

  const setActiveGesture = useCallback(
    (active: boolean) => {
      activeGestureRef.current = active;
      if (active) {
        setInteractingDom(true);
        if (settleTimerRef.current !== null) {
          window.clearTimeout(settleTimerRef.current);
          settleTimerRef.current = null;
        }
      } else if (rafIdRef.current === null) {
        scheduleSettle(40);
      }
    },
    [scheduleSettle, setInteractingDom],
  );

  const screenToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const rect = getViewportRect();
      const vp = currentRef.current;
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - vp.x) / vp.zoom,
        y: (clientY - rect.top - vp.y) / vp.zoom,
      };
    },
    [getViewportRect],
  );

  const applyTargetViewport = useCallback(
    (
      nextTar: CanvasViewport,
      defaultProfile: "wheel" | "pinch" | "programmatic",
      opts?: CameraActionOptions,
    ) => {
      targetRef.current = nextTar;
      if (opts?.animate === false || opts?.profile === "instant") {
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
        currentRef.current = { ...nextTar };
        setInteractingDom(true);
        applyDomFrame(nextTar, false);
        if (!activeGestureRef.current) {
          scheduleSettle(SETTLE_IDLE_MS);
        }
        return;
      }
      activeProfileRef.current = opts?.profile ?? defaultProfile;
      ensureLoopRunning();
    },
    [applyDomFrame, ensureLoopRunning, scheduleSettle, setInteractingDom],
  );

  const panBy = useCallback(
    (dx: number, dy: number, opts?: CameraActionOptions) => {
      applyTargetViewport(
        {
          x: targetRef.current.x + dx,
          y: targetRef.current.y + dy,
          zoom: targetRef.current.zoom,
        },
        "pinch",
        opts,
      );
    },
    [applyTargetViewport],
  );

  const panTo = useCallback(
    (x: number, y: number, opts?: CameraActionOptions) => {
      applyTargetViewport({ x, y, zoom: targetRef.current.zoom }, "programmatic", opts);
    },
    [applyTargetViewport],
  );

  const zoomAtScreenPoint = useCallback(
    (clientX: number, clientY: number, nextZoom: number, opts?: CameraActionOptions) => {
      const rect = getViewportRect();
      if (!rect) return;
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const clamped = clampZoom(nextZoom);

      const tar = targetRef.current;
      const wx = (sx - tar.x) / tar.zoom;
      const wy = (sy - tar.y) / tar.zoom;
      applyTargetViewport(
        {
          x: sx - wx * clamped,
          y: sy - wy * clamped,
          zoom: clamped,
        },
        "wheel",
        opts,
      );
    },
    [applyTargetViewport, clampZoom, getViewportRect],
  );

  const zoomByFactorAtScreenPoint = useCallback(
    (clientX: number, clientY: number, factor: number, opts?: CameraActionOptions) => {
      zoomAtScreenPoint(clientX, clientY, targetRef.current.zoom * factor, opts);
    },
    [zoomAtScreenPoint],
  );

  const flyToViewport = useCallback(
    (viewport: CanvasViewport, opts?: CameraActionOptions) => {
      const clamped: CanvasViewport = {
        x: viewport.x,
        y: viewport.y,
        zoom: clampZoom(viewport.zoom),
      };
      if (opts?.animate === false || opts?.profile === "instant") {
        setImmediateViewport(clamped);
        return;
      }
      applyTargetViewport(clamped, "programmatic", opts);
    },
    [applyTargetViewport, clampZoom, setImmediateViewport],
  );

  const handleZoomWheel = useCallback(
    (e: WheelEvent, fallbackSize?: { width: number; height: number }) => {
      const el = viewportRef.current;
      const pageW = el?.clientWidth || fallbackSize?.width || 1200;
      const pageH = el?.clientHeight || fallbackSize?.height || 800;
      const normX = normalizeCanvasWheelDelta(e.deltaX, e.deltaMode, pageW);
      const normY = normalizeCanvasWheelDelta(e.deltaY, e.deltaMode, pageH);
      const dominantDelta = Math.abs(normY) >= Math.abs(normX) ? normY : normX;
      if (dominantDelta === 0) return;

      const isPinch =
        (e.ctrlKey || e.metaKey) && !physicalCtrlRef.current && !physicalMetaRef.current;
      const isDiscrete = !isPinch && isDiscreteMouseWheelEvent(e);
      const clampedDelta = Math.max(-240, Math.min(240, dominantDelta));
      // Pinch events carry smaller continuous deltas so scale slightly firmer than raw mouse scroll
      const sensitivity = isPinch ? 0.0085 : 0.0022;
      const zoomFactor = Math.exp(-clampedDelta * sensitivity);

      zoomByFactorAtScreenPoint(e.clientX, e.clientY, zoomFactor, {
        profile: isDiscrete ? "wheel" : "pinch",
      });
    },
    [viewportRef, zoomByFactorAtScreenPoint],
  );

  const getViewport = useCallback(() => currentRef.current, []);
  const getTargetViewport = useCallback(() => targetRef.current, []);
  const isPhysicalCtrlOrMetaPressed = useCallback(
    () => physicalCtrlRef.current || physicalMetaRef.current,
    [],
  );

  return useMemo(
    () => ({
      getViewport,
      getTargetViewport,
      isPhysicalCtrlOrMetaPressed,
      screenToWorld,
      setImmediateViewport,
      setActiveGesture,
      panBy,
      panTo,
      zoomAtScreenPoint,
      zoomByFactorAtScreenPoint,
      flyToViewport,
      handleZoomWheel,
    }),
    [
      flyToViewport,
      getTargetViewport,
      getViewport,
      handleZoomWheel,
      isPhysicalCtrlOrMetaPressed,
      panBy,
      panTo,
      screenToWorld,
      setActiveGesture,
      setImmediateViewport,
      zoomAtScreenPoint,
      zoomByFactorAtScreenPoint,
    ],
  );
}
