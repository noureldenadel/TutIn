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
import type { CanvasEdgeStyle } from "@/lib/app-settings";
import {
  CANVAS_CARD_GAP,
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

function buildRoundedOrthogonalPath(
  rawPoints: ReadonlyArray<{ x: number; y: number }>,
  maxRadius = 8,
): string {
  const pts: Array<{ x: number; y: number }> = [];
  for (const pt of rawPoints) {
    const prev = pts[pts.length - 1];
    if (prev && Math.abs(prev.x - pt.x) < 0.5 && Math.abs(prev.y - pt.y) < 0.5) continue;
    pts.push(pt);
  }
  // Remove collinear intermediate points
  const simplified: Array<{ x: number; y: number }> = [];
  for (const pt of pts) {
    while (simplified.length >= 2) {
      const a = simplified[simplified.length - 2]!;
      const b = simplified[simplified.length - 1]!;
      const sameX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - pt.x) < 0.5;
      const sameY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - pt.y) < 0.5;
      if (sameX || sameY) {
        simplified.pop();
      } else {
        break;
      }
    }
    simplified.push(pt);
  }
  if (simplified.length === 0) return "";
  if (simplified.length === 1) return `M ${simplified[0]!.x} ${simplified[0]!.y}`;

  let d = `M ${simplified[0]!.x} ${simplified[0]!.y}`;
  for (let i = 1; i < simplified.length - 1; i += 1) {
    const prev = simplified[i - 1]!;
    const curr = simplified[i]!;
    const next = simplified[i + 1]!;
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 0.5 || len2 < 0.5) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }
    const r = Math.min(maxRadius, len1 / 2, len2 / 2);
    const p1x = curr.x - (v1x / len1) * r;
    const p1y = curr.y - (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;
    d += ` L ${p1x} ${p1y} Q ${curr.x} ${curr.y}, ${p2x} ${p2y}`;
  }
  const last = simplified[simplified.length - 1]!;
  d += ` L ${last.x} ${last.y}`;
  return d;
}

function buildGeneralElbowPath(
  from: { x: number; y: number; side: CanvasSide },
  to: { x: number; y: number; side: CanvasSide },
): string {
  const fromHoriz = from.side === "left" || from.side === "right";
  const toHoriz = to.side === "left" || to.side === "right";
  const stub = 24;

  if (fromHoriz && toHoriz) {
    const forward =
      (from.side === "right" && to.x >= from.x + 12) ||
      (from.side === "left" && to.x <= from.x - 12);
    if (forward) {
      const midX = (from.x + to.x) / 2;
      return buildRoundedOrthogonalPath([
        { x: from.x, y: from.y },
        { x: midX, y: from.y },
        { x: midX, y: to.y },
        { x: to.x, y: to.y },
      ]);
    }
    const outX = from.x + (from.side === "right" ? stub : -stub);
    const inX = to.x + (to.side === "right" ? stub : -stub);
    const midY = (from.y + to.y) / 2;
    return buildRoundedOrthogonalPath([
      { x: from.x, y: from.y },
      { x: outX, y: from.y },
      { x: outX, y: midY },
      { x: inX, y: midY },
      { x: inX, y: to.y },
      { x: to.x, y: to.y },
    ]);
  }

  if (!fromHoriz && !toHoriz) {
    const forward =
      (from.side === "bottom" && to.y >= from.y + 12) ||
      (from.side === "top" && to.y <= from.y - 12);
    if (forward) {
      const midY = (from.y + to.y) / 2;
      return buildRoundedOrthogonalPath([
        { x: from.x, y: from.y },
        { x: from.x, y: midY },
        { x: to.x, y: midY },
        { x: to.x, y: to.y },
      ]);
    }
    const outY = from.y + (from.side === "bottom" ? stub : -stub);
    const inY = to.y + (to.side === "bottom" ? stub : -stub);
    const midX = (from.x + to.x) / 2;
    return buildRoundedOrthogonalPath([
      { x: from.x, y: from.y },
      { x: from.x, y: outY },
      { x: midX, y: outY },
      { x: midX, y: inY },
      { x: to.x, y: inY },
      { x: to.x, y: to.y },
    ]);
  }

  return buildRoundedOrthogonalPath(
    fromHoriz
      ? [
          { x: from.x, y: from.y },
          { x: to.x, y: from.y },
          { x: to.x, y: to.y },
        ]
      : [
          { x: from.x, y: from.y },
          { x: from.x, y: to.y },
          { x: to.x, y: to.y },
        ],
  );
}

function buildEdgePath(
  fromCard: CanvasCard,
  toCard: CanvasCard,
  fromPoint: { x: number; y: number; side: CanvasSide },
  toPoint: { x: number; y: number; side: CanvasSide },
  edgeStyle: CanvasEdgeStyle,
): string {
  if (edgeStyle === "curved") {
    const { c1x, c1y, c2x, c2y } = getBezierPoints(fromPoint, toPoint);
    return `M ${fromPoint.x} ${fromPoint.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${toPoint.x} ${toPoint.y}`;
  }

  const sameArtboard = fromCard.groupId !== null && fromCard.groupId === toCard.groupId;

  // Gutter-centered orthogonal routing for column-wrap jumps inside artboards
  if (
    sameArtboard &&
    fromPoint.side === "right" &&
    toPoint.side === "left" &&
    toCard.x > fromCard.x + fromCard.width - 12 &&
    toCard.y < fromCard.y - 40 &&
    toPoint.x - fromPoint.x >= 8
  ) {
    const gutterX = Math.max(
      fromPoint.x + 4,
      Math.min(toPoint.x - 4, toCard.x - CANVAS_CARD_GAP / 2),
    );
    return buildRoundedOrthogonalPath([
      { x: fromPoint.x, y: fromPoint.y },
      { x: gutterX, y: fromPoint.y },
      { x: gutterX, y: toPoint.y },
      { x: toPoint.x, y: toPoint.y },
    ]);
  }

  // Gutter-centered orthogonal routing for row-wrap jumps inside artboards
  if (
    sameArtboard &&
    fromPoint.side === "bottom" &&
    toPoint.side === "top" &&
    toCard.y > fromCard.y + fromCard.height - 12 &&
    toCard.x < fromCard.x - 40 &&
    toPoint.y - fromPoint.y >= 8
  ) {
    const gutterY = Math.max(
      fromPoint.y + 4,
      Math.min(toPoint.y - 4, toCard.y - CANVAS_CARD_GAP / 2),
    );
    return buildRoundedOrthogonalPath([
      { x: fromPoint.x, y: fromPoint.y },
      { x: fromPoint.x, y: gutterY },
      { x: toPoint.x, y: gutterY },
      { x: toPoint.x, y: toPoint.y },
    ]);
  }

  return buildGeneralElbowPath(fromPoint, toPoint);
}

interface ComputedEdgeGeometry {
  edge: CanvasEdge;
  d: string;
  isAuto: boolean;
}

export const CanvasEdgesLayer = memo(
  forwardRef<
    CanvasEdgesHandle,
    {
      edges: CanvasEdge[];
      cards: CanvasCard[];
      zoom: number;
      edgeStyle?: CanvasEdgeStyle | undefined;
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
      edgeStyle = "curved",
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

    const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

    useEffect(() => {
      if (!interactive) {
        setHoveredEdgeId(null);
      }
    }, [interactive]);

    // Pure geometry memoized ONLY on edges + cards + edgeStyle (never recomputed during zoom/pan)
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
        const d = buildEdgePath(fromCard, toCard, fromPoint, toPoint, edgeStyle);
        result.push({
          edge,
          d,
          isAuto: edge.edgeKind === "auto-chrono",
        });
      }
      return result;
    }, [edges, cardById, edgeStyle]);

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
        return buildEdgePath(fromCard, snapCard, fromPoint, toPoint, edgeStyle);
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
      if (edgeStyle === "elbow") {
        return buildGeneralElbowPath(fromPoint, toPoint);
      }
      const { c1x, c1y, c2x, c2y } = getBezierPoints(fromPoint, toPoint);
      return `M ${fromPoint.x} ${fromPoint.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${toPoint.x} ${toPoint.y}`;
    }, [connectingFrom, connectingSnapTarget, cardById, edgeStyle]);

    const liveZoomRef = useRef(zoom);
    const applyZoomToSvg = useCallback((nextZoom: number) => {
      liveZoomRef.current = nextZoom;
      const svg = svgRef.current;
      if (!svg) return;

      const edgeScale = computeCanvasEdgeScale(nextZoom);
      const hitStrokeWidth = computeEdgeHitStrokeWidth(nextZoom, 16);
      const autoOpacity = computeCanvasEdgeOpacity(nextZoom, true, false);
      const manualOpacity = computeCanvasEdgeOpacity(nextZoom, false, false);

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
    const autoMarkerSize = 8 * edgeScale;
    const manualMarkerSize = 9 * edgeScale;
    const manualHoverMarkerSize = 10 * edgeScale;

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

        {computedEdges.map(({ edge, d, isAuto }) => {
          const isSelected = edge.id === selectedEdgeId;
          const isHovered = interactive && hoveredEdgeId === edge.id;
          const baseWidth = isSelected ? 2.8 : isHovered ? (isAuto ? 2.4 : 3) : isAuto ? 1.6 : 2;

          return (
            <g
              key={edge.id}
              onPointerEnter={interactive ? () => setHoveredEdgeId(edge.id) : undefined}
              onPointerLeave={() => setHoveredEdgeId((curr) => (curr === edge.id ? null : curr))}
            >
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
                onDoubleClick={(e) => {
                  if (!interactive) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onDeleteEdge(edge.id);
                }}
                onContextMenu={(e) => {
                  if (!interactive) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onContextMenuEdge?.(edge.id, e);
                }}
              />

              <path
                d={d}
                fill="none"
                stroke={
                  isSelected
                    ? "var(--primary)"
                    : isHovered
                      ? "var(--foreground)"
                      : isAuto
                        ? "var(--muted-foreground)"
                        : "var(--foreground)"
                }
                style={{
                  strokeWidth: `calc(${baseWidth}px * var(--edge-scale, 1))`,
                  strokeOpacity: isSelected
                    ? 1
                    : isHovered
                      ? isAuto
                        ? 0.85
                        : 0.92
                      : isAuto
                        ? "var(--edge-auto-opacity)"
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
