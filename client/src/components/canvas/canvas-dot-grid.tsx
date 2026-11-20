import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import { computeCanvasDotGridMetrics } from "@/components/canvas/canvas-tokens";
import { SETTINGS_CHANGED_EVENT } from "@/lib/app-settings";

export interface CanvasDotGridHandle {
  draw: (x: number, y: number, zoom: number) => void;
}

const PATTERN_TILE_SIZE = 128;

export const CanvasDotGrid = memo(
  forwardRef<
    CanvasDotGridHandle,
    {
      x: number;
      y: number;
      zoom: number;
      baseStep?: number | undefined;
    }
  >(function CanvasDotGrid({ x, y, zoom, baseStep = 24 }, ref) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const tileCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });
    const latestCameraRef = useRef({ x, y, zoom });
    const colorRef = useRef<string>("rgba(128, 128, 128, 1)");
    const lastTileKeyRef = useRef<string>("");

    const resolveColor = useCallback(() => {
      const el = canvasRef.current;
      if (!el || typeof window === "undefined") return;
      const computed = window.getComputedStyle(el).color;
      if (computed) {
        colorRef.current = computed;
        lastTileKeyRef.current = "";
      }
    }, []);

    const drawGrid = useCallback(
      (camX: number, camY: number, camZoom: number) => {
        latestCameraRef.current = { x: camX, y: camY, zoom: camZoom };
        const canvas = canvasRef.current;
        if (!canvas) return;
        const { width, height, dpr } = sizeRef.current;
        if (width <= 0 || height <= 0) return;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const m = computeCanvasDotGridMetrics(camX, camY, camZoom, baseStep);
        const color = colorRef.current;

        if (!tileCanvasRef.current) {
          tileCanvasRef.current = document.createElement("canvas");
          tileCanvasRef.current.width = PATTERN_TILE_SIZE;
          tileCanvasRef.current.height = PATTERN_TILE_SIZE;
        }
        const tile = tileCanvasRef.current;
        const tileCtx = tile.getContext("2d");

        if (tileCtx && typeof DOMMatrix !== "undefined") {
          const tileRadius = m.dotRadius * dpr * (PATTERN_TILE_SIZE / m.majorPx);
          const minorRounded = Math.round(m.minorOpacity * 1000) / 1000;
          const radiusRounded = Math.round(tileRadius * 100) / 100;
          const tileKey = `${color}|${radiusRounded}|${minorRounded}|${m.majorOpacity}`;

          if (tileKey !== lastTileKeyRef.current) {
            lastTileKeyRef.current = tileKey;
            tileCtx.clearRect(0, 0, PATTERN_TILE_SIZE, PATTERN_TILE_SIZE);
            const q = PATTERN_TILE_SIZE * 0.25;
            const tq = PATTERN_TILE_SIZE * 0.75;

            tileCtx.fillStyle = color;
            tileCtx.globalAlpha = m.majorOpacity;
            tileCtx.beginPath();
            tileCtx.arc(q, q, tileRadius, 0, Math.PI * 2);
            tileCtx.fill();

            if (m.minorOpacity > 0.004) {
              tileCtx.globalAlpha = m.minorOpacity;
              tileCtx.beginPath();
              tileCtx.arc(tq, q, tileRadius, 0, Math.PI * 2);
              tileCtx.moveTo(q + tileRadius, tq);
              tileCtx.arc(q, tq, tileRadius, 0, Math.PI * 2);
              tileCtx.moveTo(tq + tileRadius, tq);
              tileCtx.arc(tq, tq, tileRadius, 0, Math.PI * 2);
              tileCtx.fill();
            }
          }

          const pattern = ctx.createPattern(tile, "repeat");
          if (pattern && typeof pattern.setTransform === "function") {
            const scale = m.majorPx / PATTERN_TILE_SIZE;
            pattern.setTransform(
              new DOMMatrix().translate(m.patternX, m.patternY).scale(scale, scale),
            );
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, width, height);
            ctx.fillStyle = pattern;
            ctx.fillRect(0, 0, width, height);
            return;
          }
        }

        // Direct vector fallback when DOMMatrix/CanvasPattern.setTransform is unavailable
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);
        const startX = m.patternX - m.majorPx;
        const startY = m.patternY - m.majorPx;
        ctx.fillStyle = color;

        ctx.globalAlpha = m.majorOpacity;
        ctx.beginPath();
        for (let py = startY; py < height + m.majorPx; py += m.majorPx) {
          for (let px = startX; px < width + m.majorPx; px += m.majorPx) {
            const cx = px + m.quarterPx;
            const cy = py + m.quarterPx;
            ctx.moveTo(cx + m.dotRadius, cy);
            ctx.arc(cx, cy, m.dotRadius, 0, Math.PI * 2);
          }
        }
        ctx.fill();

        if (m.minorOpacity > 0.004) {
          ctx.globalAlpha = m.minorOpacity;
          ctx.beginPath();
          for (let py = startY; py < height + m.majorPx; py += m.majorPx) {
            for (let px = startX; px < width + m.majorPx; px += m.majorPx) {
              const qx = px + m.quarterPx;
              const tqx = px + m.threeQuarterPx;
              const qy = py + m.quarterPx;
              const tqy = py + m.threeQuarterPx;
              ctx.moveTo(tqx + m.dotRadius, qy);
              ctx.arc(tqx, qy, m.dotRadius, 0, Math.PI * 2);
              ctx.moveTo(qx + m.dotRadius, tqy);
              ctx.arc(qx, tqy, m.dotRadius, 0, Math.PI * 2);
              ctx.moveTo(tqx + m.dotRadius, tqy);
              ctx.arc(tqx, tqy, m.dotRadius, 0, Math.PI * 2);
            }
          }
          ctx.fill();
        }
      },
      [baseStep],
    );

    useImperativeHandle(
      ref,
      () => ({
        draw: drawGrid,
      }),
      [drawGrid],
    );

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const syncSizeAndDraw = () => {
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.max(1, Math.round(rect.width * dpr));
        const pixelH = Math.max(1, Math.round(rect.height * dpr));
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
          canvas.width = pixelW;
          canvas.height = pixelH;
        }
        sizeRef.current = { width: rect.width, height: rect.height, dpr };
        lastTileKeyRef.current = "";
        const cam = latestCameraRef.current;
        drawGrid(cam.x, cam.y, cam.zoom);
      };

      resolveColor();
      syncSizeAndDraw();

      const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncSizeAndDraw) : null;
      ro?.observe(canvas);

      const handleThemeUpdate = () => {
        resolveColor();
        const cam = latestCameraRef.current;
        drawGrid(cam.x, cam.y, cam.zoom);
      };

      const mo =
        typeof MutationObserver !== "undefined" ? new MutationObserver(handleThemeUpdate) : null;
      mo?.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "data-theme-preset"],
      });

      window.addEventListener(SETTINGS_CHANGED_EVENT, handleThemeUpdate);
      window.addEventListener("resize", syncSizeAndDraw);

      return () => {
        ro?.disconnect();
        mo?.disconnect();
        window.removeEventListener(SETTINGS_CHANGED_EVENT, handleThemeUpdate);
        window.removeEventListener("resize", syncSizeAndDraw);
      };
    }, [drawGrid, resolveColor]);

    useEffect(() => {
      drawGrid(x, y, zoom);
    }, [drawGrid, x, y, zoom]);

    return (
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 size-full text-foreground"
        aria-hidden="true"
      />
    );
  }),
);
