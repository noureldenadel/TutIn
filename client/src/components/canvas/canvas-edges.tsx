import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  computeCanvasEdgeOpacity,
  computeCanvasEdgeScale,
  computeEdgeHitStrokeWidth,
} from "@/components/canvas/canvas-tokens";
import {
  getDetachedSideAnchors,
  type CanvasCard,
  type CanvasEdge,
  type CanvasSide,
} from "@/lib/course-canvas";

export interface CanvasEdgesHandle {
  setZoom: (zoom: number) => void;
}

function getBezierPoints(
  from: { x: number; y: number; side: CanvasSide },
  to: { x: number; y: number; side: CanvasSide },
): { c1x: number; c1y: number; c2x: number; c2y: number } {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const offset = Math.max(36, Math.min(130, dist * 0.42));

  const shift = (pt: { x: number; y: number; side: CanvasSide }) => {
    switch (pt.side) {
      case "top":
        return { x: pt.x, y: pt.y - offset };
      case "right":
        return { x: pt.x + offset, y: pt.y };
      case "bottom":
        return { x: pt.x, y: pt.y + offset };
      case "left":
        return { x: pt.x - offset, y: pt.y };
    }
  };

  const c1 = shift(from);
  const c2 = shift(to);
  return { c1x: c1.x, c1y: c1.y, c2x: c2.x, c2y: c2.y };
}

interface ComputedEdgeGeometry {
  edge: CanvasEdge;
  d: string;
  midX: number;
  midY: number;
  isAuto: boolean;
}

export const CanvasEdgesLayer = memo(
  forwardRef<
    CanvasEdgesHandle,
    {
      edges: CanvasEdge[];
      cards: CanvasCard[];
      zoom: number;
      selectedEdgeId: string | null;
      connectingFrom: {
        cardId: string;
        fromSide?: CanvasSide | undefined;
        pointerWorld: { x: number; y: number };
      } | null;
      connectingSnapTarget?: { cardId: string; toSide: CanvasSide } | null | undefined;
      interactive: boolean;
      onSelectEdge: (edgeId: string) => void;
      onDeleteEdge: (edgeId: string) => void;
      onContextMenuEdge?: ((edgeId: string, e: React.MouseEvent) => void) | undefined;
    }
  >(function CanvasEdgesLayer(
    {
      edges,
      cards,
      zoom,
      selectedEdgeId,
      connectingFrom,
      connectingSnapTarget,
      interactive,
      onSelectEdge,
      onDeleteEdge,
      onContextMenuEdge,
    },
    ref,
  ) {
    const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
    const svgRef = useRef<SVGSVGElement>(null);
    const autoMarkerRef = useRef<SVGMarkerElement>(null);
    const manualMarkerRef = useRef<SVGMarkerElement>(null);
    const manualHoverMarkerRef = useRef<SVGMarkerElement>(null);
    const selectedMarkerRef = useRef<SVGMarkerElement>(null);
    const autoMarkerPathRef = useRef<SVGPathElement>(null);
    const manualMarkerPathRef = useRef<SVGPathElement>(null);
    const deleteBadgeGroupRef = useRef<SVGGElement>(null);
    const deleteBadgeMidRef = useRef<{ x: number; y: number } | null>(null);

    const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

    useEffect(() => {
      if (!interactive) {
        setHoveredEdgeId(null);
      }
    }, [interactive]);

    // Pure geometry memoized ONLY on edges + cards (never recomputed during zoom/pan)
    const computedEdges = useMemo<ComputedEdgeGeometry[]>(() => {
      const result: ComputedEdgeGeometry[] = [];
      for (const edge of edges) {
        const fromCard = cardById.get(edge.fromId);
        const toCard = cardById.get(edge.toId);
        if (!fromCard || !toCard) continue;

        const { fromPoint, toPoint } = getDetachedSideAnchors(
          fromCard,
          toCard,
          edge.fromSide,
          edge.toSide,
        );
        const { c1x, c1y, c2x, c2y } = getBezierPoints(fromPoint, toPoint);
        result.push({
          edge,
          d: `M ${fromPoint.x} ${fromPoint.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${toPoint.x} ${toPoint.y}`,
          midX: 0.125 * fromPoint.x + 0.375 * c1x + 0.375 * c2x + 0.125 * toPoint.x,
          midY: 0.125 * fromPoint.y + 0.375 * c1y + 0.375 * c2y + 0.125 * toPoint.y,
          isAuto: edge.edgeKind === "auto-chrono",
        });
      }
      return result;
    }, [edges, cardById]);

    const previewPath = useMemo(() => {
      if (!connectingFrom) return null;
      const fromCard = cardById.get(connectingFrom.cardId);
      if (!fromCard) return null;

      const snapCard = connectingSnapTarget ? cardById.get(connectingSnapTarget.cardId) : undefined;
      if (snapCard && connectingSnapTarget) {
        const { fromPoint, toPoint } = getDetachedSideAnchors(
          fromCard,
          snapCard,
          connectingFrom.fromSide,
          connectingSnapTarget.toSide,
        );
        const { c1x, c1y, c2x, c2y } = getBezierPoints(fromPoint, toPoint);
        return `M ${fromPoint.x} ${fromPoint.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${toPoint.x} ${toPoint.y}`;
      }

      const targetRect = {
        x: connectingFrom.pointerWorld.x,
        y: connectingFrom.pointerWorld.y,
        width: 1,
        height: 1,
      };
      const { fromPoint, toPoint } = getDetachedSideAnchors(
        fromCard,
        targetRect,
        connectingFrom.fromSide,
      );
      const { c1x, c1y, c2x, c2y } = getBezierPoints(fromPoint, toPoint);
      return `M ${fromPoint.x} ${fromPoint.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${toPoint.x} ${toPoint.y}`;
    }, [connectingFrom, connectingSnapTarget, cardById]);

    const liveZoomRef = useRef(zoom);
    const applyZoomToSvg = useCallback((nextZoom: number) => {
      liveZoomRef.current = nextZoom;
      const svg = svgRef.current;
      if (!svg) return;

      const edgeScale = computeCanvasEdgeScale(nextZoom);
      const hitStrokeWidth = computeEdgeHitStrokeWidth(nextZoom, 16);
      const autoOpacity = computeCanvasEdgeOpacity(nextZoom, true, false);
      const manualOpacity = computeCanvasEdgeOpacity(nextZoom, false, false);
      const deleteBadgeScale = Math.min(3.5, edgeScale);

      svg.style.setProperty("--edge-scale", String(edgeScale));
      svg.style.setProperty("--edge-hit-w", `${hitStrokeWidth}px`);
      svg.style.setProperty("--edge-halo-w", `${18 * edgeScale}px`);
      svg.style.setProperty("--edge-auto-opacity", String(autoOpacity));
      svg.style.setProperty("--edge-manual-opacity", String(manualOpacity));
      svg.style.setProperty("--edge-dash", `${6 * edgeScale} ${5 * edgeScale}`);
      svg.style.setProperty("--edge-preview-dash", `${5 * edgeScale} ${4 * edgeScale}`);

      const autoMarkerSize = String(8 * edgeScale);
      const manualMarkerSize = String(9 * edgeScale);
      const manualHoverMarkerSize = String(10 * edgeScale);

      if (autoMarkerRef.current) {
        autoMarkerRef.current.setAttribute("markerWidth", autoMarkerSize);
        autoMarkerRef.current.setAttribute("markerHeight", autoMarkerSize);
      }
      if (manualMarkerRef.current) {
        manualMarkerRef.current.setAttribute("markerWidth", manualMarkerSize);
        manualMarkerRef.current.setAttribute("markerHeight", manualMarkerSize);
      }
      if (manualHoverMarkerRef.current) {
        manualHoverMarkerRef.current.setAttribute("markerWidth", manualHoverMarkerSize);
        manualHoverMarkerRef.current.setAttribute("markerHeight", manualHoverMarkerSize);
      }
      if (selectedMarkerRef.current) {
        selectedMarkerRef.current.setAttribute("markerWidth", manualHoverMarkerSize);
        selectedMarkerRef.current.setAttribute("markerHeight", manualHoverMarkerSize);
      }
      if (autoMarkerPathRef.current) {
        autoMarkerPathRef.current.setAttribute(
          "stroke-opacity",
          String(Math.min(0.85, autoOpacity + 0.15)),
        );
      }
      if (manualMarkerPathRef.current) {
        manualMarkerPathRef.current.setAttribute(
          "fill-opacity",
          String(Math.min(0.92, manualOpacity + 0.08)),
        );
      }
      if (deleteBadgeGroupRef.current && deleteBadgeMidRef.current) {
        const { x, y } = deleteBadgeMidRef.current;
        deleteBadgeGroupRef.current.setAttribute(
          "transform",
          `translate(${x}, ${y}) scale(${deleteBadgeScale})`,
        );
      }
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        setZoom: applyZoomToSvg,
      }),
      [applyZoomToSvg],
    );

    useEffect(() => {
      applyZoomToSvg(zoom);
    }, [applyZoomToSvg, zoom, selectedEdgeId]);

    const effectiveZoom = liveZoomRef.current;
    const edgeScale = computeCanvasEdgeScale(effectiveZoom);
    const hitStrokeWidth = computeEdgeHitStrokeWidth(effectiveZoom, 16);
    const autoOpacity = computeCanvasEdgeOpacity(effectiveZoom, true, false);
    const manualOpacity = computeCanvasEdgeOpacity(effectiveZoom, false, false);
    const deleteBadgeScale = Math.min(3.5, edgeScale);
    const autoMarkerSize = 8 * edgeScale;
    const manualMarkerSize = 9 * edgeScale;
    const manualHoverMarkerSize = 10 * edgeScale;

    deleteBadgeMidRef.current = null;
    if (selectedEdgeId) {
      const sel = computedEdges.find((item) => item.edge.id === selectedEdgeId && !item.isAuto);
      if (sel) {
        deleteBadgeMidRef.current = { x: sel.midX, y: sel.midY };
      }
    }

    return (
      <svg
        ref={svgRef}
        className="pointer-events-none absolute inset-0 overflow-visible"
        style={
          {
            width: 1,
            height: 1,
            "--edge-scale": String(edgeScale),
            "--edge-hit-w": `${hitStrokeWidth}px`,
            "--edge-halo-w": `${18 * edgeScale}px`,
            "--edge-auto-opacity": String(autoOpacity),
            "--edge-manual-opacity": String(manualOpacity),
            "--edge-dash": `${6 * edgeScale} ${5 * edgeScale}`,
            "--edge-preview-dash": `${5 * edgeScale} ${4 * edgeScale}`,
          } as CSSProperties
        }
        aria-hidden="true"
      >
        <defs>
          <marker
            ref={autoMarkerRef}
            id="canvas-arrow-auto"
            viewBox="0 0 8 8"
            markerWidth={autoMarkerSize}
            markerHeight={autoMarkerSize}
            refX="6.5"
            refY="4"
            orient="auto"
            markerUnits="userSpaceOnUse"
          >
            <path
              ref={autoMarkerPathRef}
              d="M 1 1 L 7 4 L 1 7"
              fill="none"
              stroke="var(--muted-foreground)"
              strokeOpacity={Math.min(0.85, autoOpacity + 0.15)}
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </marker>
          <marker
            ref={manualMarkerRef}
            id="canvas-arrow-manual"
            viewBox="0 0 9 9"
            markerWidth={manualMarkerSize}
            markerHeight={manualMarkerSize}
            refX="7"
            refY="4.5"
            orient="auto"
            markerUnits="userSpaceOnUse"
          >
            <path
              ref={manualMarkerPathRef}
              d="M 1 1 L 8 4.5 L 1 8 Z"
              fill="var(--foreground)"
              fillOpacity={Math.min(0.92, manualOpacity + 0.08)}
            />
          </marker>
          <marker
            ref={manualHoverMarkerRef}
            id="canvas-arrow-manual-hover"
            viewBox="0 0 9 9"
            markerWidth={manualHoverMarkerSize}
            markerHeight={manualHoverMarkerSize}
            refX="7"
            refY="4.5"
            orient="auto"
            markerUnits="userSpaceOnUse"
          >
            <path d="M 1 1 L 8 4.5 L 1 8 Z" fill="var(--foreground)" fillOpacity="0.95" />
          </marker>
          <marker
            ref={selectedMarkerRef}
            id="canvas-arrow-selected"
            viewBox="0 0 9 9"
            markerWidth={manualHoverMarkerSize}
            markerHeight={manualHoverMarkerSize}
            refX="7"
            refY="4.5"
            orient="auto"
            markerUnits="userSpaceOnUse"
          >
            <path d="M 1 1 L 8 4.5 L 1 8 Z" fill="var(--primary)" />
          </marker>
        </defs>

        {computedEdges.map(({ edge, d, midX, midY, isAuto }) => {
          const isSelected = edge.id === selectedEdgeId;
          const isHovered = !isAuto && interactive && hoveredEdgeId === edge.id;
          const baseWidth = isSelected ? 2.8 : isAuto ? 1.6 : isHovered ? 3 : 2;

          return (
            <g
              key={edge.id}
              onPointerEnter={!isAuto && interactive ? () => setHoveredEdgeId(edge.id) : undefined}
              onPointerLeave={
                !isAuto
                  ? () => setHoveredEdgeId((curr) => (curr === edge.id ? null : curr))
                  : undefined
              }
            >
              {!isAuto && (
                <>
                  {/* Obsidian-style translucent interaction halo on hover / selection */}
                  <path
                    d={d}
                    fill="none"
                    stroke={isSelected ? "var(--primary)" : "var(--foreground)"}
                    strokeOpacity={isSelected ? (isHovered ? 0.18 : 0.12) : isHovered ? 0.11 : 0}
                    strokeLinecap="round"
                    style={{ strokeWidth: "var(--edge-halo-w)" }}
                    className="pointer-events-none transition-[stroke-opacity] duration-150 ease-out"
                  />
                  <path
                    d={d}
                    fill="none"
                    stroke="transparent"
                    strokeLinecap="round"
                    style={{ strokeWidth: "var(--edge-hit-w)" }}
                    className={
                      interactive ? "pointer-events-auto cursor-pointer" : "pointer-events-none"
                    }
                    onPointerDown={(e) => {
                      if (!interactive || e.button === 1) return;
                      e.stopPropagation();
                    }}
                    onClick={(e) => {
                      if (!interactive) return;
                      e.stopPropagation();
                      onSelectEdge(edge.id);
                    }}
                    onContextMenu={(e) => {
                      if (!interactive) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onContextMenuEdge?.(edge.id, e);
                    }}
                  />
                </>
              )}

              <path
                d={d}
                fill="none"
                stroke={
                  isSelected
                    ? "var(--primary)"
                    : isAuto
                      ? "var(--muted-foreground)"
                      : "var(--foreground)"
                }
                style={{
                  strokeWidth: `calc(${baseWidth}px * var(--edge-scale, 1))`,
                  strokeOpacity: isSelected
                    ? 1
                    : isAuto
                      ? "var(--edge-auto-opacity)"
                      : isHovered
                        ? 0.92
                        : "var(--edge-manual-opacity)",
                  strokeDasharray: edge.style === "dashed" ? "var(--edge-dash)" : undefined,
                }}
                markerEnd={
                  isSelected
                    ? "url(#canvas-arrow-selected)"
                    : isAuto
                      ? "url(#canvas-arrow-auto)"
                      : isHovered
                        ? "url(#canvas-arrow-manual-hover)"
                        : "url(#canvas-arrow-manual)"
                }
              />

              {!isAuto && isSelected && interactive && (
                <g
                  ref={deleteBadgeGroupRef}
                  className="pointer-events-auto cursor-pointer"
                  transform={`translate(${midX}, ${midY}) scale(${deleteBadgeScale})`}
                  onPointerDown={(e) => {
                    if (e.button === 1) return;
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteEdge(edge.id);
                  }}
                >
                  <circle r="10" fill="var(--card)" stroke="var(--border)" strokeWidth="1.2" />
                  <path
                    d="M -3.5 -3.5 L 3.5 3.5 M 3.5 -3.5 L -3.5 3.5"
                    stroke="var(--destructive)"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </g>
              )}
            </g>
          );
        })}

        {previewPath && (
          <path
            d={previewPath}
            fill="none"
            stroke="var(--primary)"
            style={{
              strokeWidth: "calc(2px * var(--edge-scale, 1))",
              strokeDasharray: "var(--edge-preview-dash)",
            }}
            markerEnd="url(#canvas-arrow-selected)"
          />
        )}
      </svg>
    );
  }),
);
