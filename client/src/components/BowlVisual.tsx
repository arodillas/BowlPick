import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import type { BowlDragPayload } from '@bowlpick/shared';

export interface RemoteDragState {
  dx: number;
  dy: number;
  tilt: number;
  isDragging: boolean;
  pickerName: string;
}

interface BowlVisualProps {
  slipCount: number;
  mode?: 'open' | 'drawing';
  canInteract: boolean;
  canDraw: boolean;
  activePickerName: string | null;
  shakeCount: number;
  isPulseShaking: boolean;
  shakerName: string | null;
  remoteDrag: RemoteDragState | null;
  soundEnabled: boolean;
  isDropTargetActive?: boolean;
  recentDropLabel?: string | null;
  dropZoneRef?: React.RefObject<HTMLDivElement | null>;
  onToggleSound: () => void;
  onDragEmit: (payload: Omit<BowlDragPayload, 'roomCode' | 'playerToken'>) => void;
  onTriggerMix: () => void;
  onDraw: () => void;
}

interface SlipPhysics {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  vAngle: number;
  paletteIndex: number;
}

interface StagedSlip {
  id: number;
  paletteIndex: number;
}

interface DraggingOutSlip {
  id: number;
  paletteIndex: number;
  x: number;
  y: number;
  overTray: boolean;
}

type BowlToolMode = 'shake' | 'pick';

const MAX_OFFSET_X = 52;
const MAX_OFFSET_Y = 26;
const MAX_TILT_DEG = 18;
const SHAKE_THRESHOLD_PX = 140;
const DRAG_EMIT_INTERVAL_MS = 60;
const MIX_COOLDOWN_MS = 520;
const TAP_MAX_DIST_PX = 10;
const PICK_ANIM_DURATION_MS = 280;

// Fishbowl inner elliptical boundary (in pixels relative to belly center)
const INNER_RX = 82;
const INNER_RY = 62;
const SLIP_HALF_X = 24;
const SLIP_HALF_Y = 16;
const GRAVITY = 680;
const DAMPING = 0.952;
const RESTITUTION = 0.5;

const SLIP_PALETTES = [
  { front: '#ffffff', back: '#dfe3ec', shade: '#f0f2f7', outline: '#52525b' },
  { front: '#fdfdfd', back: '#d6d9e4', shade: '#ebedf4', outline: '#4a4a52' },
  { front: '#f5f5f7', back: '#d8dce7', shade: '#e8ebf2', outline: '#52525b' },
  { front: '#faf8f5', back: '#e4dfd7', shade: '#efebe4', outline: '#5c534a' },
  { front: '#f1f5f9', back: '#d4dce7', shade: '#e3e9f2', outline: '#52525b' },
  { front: '#fcfaf2', back: '#e7e0cf', shade: '#f2ecdc', outline: '#5c534a' },
  { front: '#f4f8fc', back: '#d5e0ec', shade: '#e6eef6', outline: '#4b5563' },
];

const RESTING_ANGLES = [-26, 18, -10, 30, -34, 8, -18, 26, -4, -28, 22, -14];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isPointOverRect(
  clientX: number,
  clientY: number,
  el: HTMLElement | null,
  pad = 24
): boolean {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return (
    clientX >= rect.left - pad &&
    clientX <= rect.right + pad &&
    clientY >= rect.top - pad &&
    clientY <= rect.bottom + pad
  );
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function createInitialSlips(count: number): SlipPhysics[] {
  const slips: SlipPhysics[] = [];
  for (let i = 0; i < count; i++) {
    const spread = count <= 1 ? 0 : (i / (count - 1)) * 2 - 1;
    const layer = Math.floor(i / 4);
    const organicShift = ((i % 3) - 1) * 5;
    const x = clamp(
      spread * (INNER_RX - SLIP_HALF_X - 6) * (layer === 0 ? 0.9 : 0.72) + organicShift,
      -(INNER_RX - SLIP_HALF_X),
      INNER_RX - SLIP_HALF_X
    );
    // Curve the resting Y position along the bottom floor of the fishbowl
    const curveLift = ((x * x) / (INNER_RX * INNER_RX)) * 12;
    const y = clamp(46 - curveLift - layer * 9 - (i % 2) * 3, 18, 46);
    slips.push({
      id: i,
      x,
      y,
      vx: 0,
      vy: 0,
      angle: RESTING_ANGLES[i % RESTING_ANGLES.length],
      vAngle: 0,
      paletteIndex: i % SLIP_PALETTES.length,
    });
  }
  return slips;
}

export function PixelPaperSlip({
  paletteIndex,
  isHovered,
}: {
  paletteIndex: number;
  isHovered: boolean;
}) {
  const p = SLIP_PALETTES[paletteIndex % SLIP_PALETTES.length];
  return (
    <svg
      viewBox="0 0 24 20"
      shapeRendering="crispEdges"
      className="pixel-art w-14 h-[46px] sm:w-[62px] sm:h-[52px] pointer-events-none block"
      aria-hidden="true"
    >
      {/* Crisp pixel hover highlight outline wrapping combined front + back folded silhouette */}
      {isHovered && (
        <>
          <rect x="4" y="1" width="17" height="1" fill="#f59e0b" />
          <rect x="3" y="2" width="1" height="2" fill="#f59e0b" />
          <rect x="21" y="2" width="1" height="1" fill="#f59e0b" />
          <rect x="22" y="3" width="1" height="12" fill="#f59e0b" />
          <rect x="21" y="15" width="1" height="1" fill="#f59e0b" />
          <rect x="19" y="16" width="2" height="1" fill="#f59e0b" />
          <rect x="1" y="3" width="2" height="1" fill="#f59e0b" />
          <rect x="0" y="4" width="1" height="12" fill="#f59e0b" />
          <rect x="1" y="16" width="1" height="1" fill="#f59e0b" />
          <rect x="2" y="17" width="16" height="1" fill="#f59e0b" />
          <rect x="18" y="16" width="1" height="1" fill="#f59e0b" />
        </>
      )}

      {/* Subtle pixel cast shadow beneath the folded slip */}
      <rect x="3" y="17" width="17" height="1" fill="rgba(43, 29, 20, 0.15)" />
      <rect x="5" y="18" width="14" height="1" fill="rgba(43, 29, 20, 0.08)" />

      {/* Back folded paper face peeking out above and to the right */}
      <rect x="5" y="3" width="16" height="12" fill={p.back} />
      <rect x="5" y="2" width="16" height="1" fill={p.outline} />
      <rect x="21" y="3" width="1" height="12" fill={p.outline} />
      <rect x="18" y="15" width="3" height="1" fill={p.outline} />
      <rect x="4" y="3" width="1" height="2" fill={p.outline} />

      {/* Front paper face overlapping the back face (plain white, zero center stripe) */}
      <rect x="2" y="5" width="16" height="10" fill={p.front} />
      <rect x="2" y="15" width="16" height="1" fill={p.shade} />
      <rect x="2" y="4" width="16" height="1" fill={p.outline} />
      <rect x="2" y="16" width="16" height="1" fill={p.outline} />
      <rect x="1" y="5" width="1" height="11" fill={p.outline} />
      <rect x="18" y="5" width="1" height="11" fill={p.outline} />
    </svg>
  );
}

/** Layer 1: Back rounded glass wall, subtle 3/4 oval open top rim, floor ellipse, and base shadow */
function FishbowlBackSvg() {
  return (
    <svg
      viewBox="0 0 80 68"
      shapeRendering="crispEdges"
      className="pixel-art w-full h-full block pointer-events-none"
      aria-hidden="true"
    >
      {/* Table drop shadow */}
      <rect x="18" y="62" width="44" height="3" fill="#2b1d14" opacity="0.22" />
      <rect x="14" y="60" width="52" height="2" fill="#2b1d14" opacity="0.14" />

      {/* 3/4 open oval top rim (back edge curves higher) */}
      <rect x="20" y="2" width="40" height="2" fill="#2b1d14" />
      <rect x="16" y="4" width="4" height="2" fill="#2b1d14" />
      <rect x="60" y="4" width="4" height="2" fill="#2b1d14" />
      <rect x="14" y="6" width="2" height="3" fill="#2b1d14" />
      <rect x="64" y="6" width="2" height="3" fill="#2b1d14" />
      <rect x="20" y="4" width="40" height="3" fill="rgba(130, 174, 206, 0.58)" />
      <rect x="16" y="6" width="48" height="4" fill="rgba(170, 206, 228, 0.5)" />
      <rect x="18" y="10" width="44" height="2" fill="rgba(195, 224, 242, 0.42)" />

      {/* Translucent pale blue-white glass belly fill */}
      <rect x="16" y="11" width="48" height="4" fill="rgba(218, 238, 248, 0.58)" />
      <rect x="12" y="15" width="56" height="6" fill="rgba(218, 238, 248, 0.54)" />
      <rect x="8" y="21" width="64" height="8" fill="rgba(218, 238, 248, 0.52)" />
      <rect x="6" y="29" width="68" height="14" fill="rgba(212, 235, 248, 0.56)" />
      <rect x="8" y="43" width="64" height="7" fill="rgba(195, 224, 242, 0.6)" />
      <rect x="12" y="50" width="56" height="5" fill="rgba(176, 210, 232, 0.66)" />
      <rect x="18" y="55" width="44" height="4" fill="rgba(160, 198, 224, 0.72)" />

      {/* Soft curved glass floor ellipse where slips visibly rest */}
      <rect x="20" y="51" width="40" height="2" fill="rgba(126, 168, 198, 0.28)" />
      <rect x="16" y="53" width="48" height="3" fill="rgba(116, 160, 194, 0.34)" />
      <rect x="20" y="56" width="40" height="3" fill="rgba(104, 146, 178, 0.42)" />

      {/* Chunky pixel outer silhouette outline */}
      <rect x="16" y="9" width="2" height="3" fill="#2b1d14" />
      <rect x="62" y="9" width="2" height="3" fill="#2b1d14" />
      <rect x="12" y="12" width="4" height="2" fill="#2b1d14" />
      <rect x="64" y="12" width="4" height="2" fill="#2b1d14" />
      <rect x="10" y="14" width="2" height="2" fill="#2b1d14" />
      <rect x="68" y="14" width="2" height="2" fill="#2b1d14" />
      <rect x="8" y="16" width="2" height="3" fill="#2b1d14" />
      <rect x="70" y="16" width="2" height="3" fill="#2b1d14" />
      <rect x="6" y="19" width="2" height="6" fill="#2b1d14" />
      <rect x="72" y="19" width="2" height="6" fill="#2b1d14" />
      <rect x="4" y="25" width="2" height="18" fill="#2b1d14" />
      <rect x="74" y="25" width="2" height="18" fill="#2b1d14" />
      <rect x="6" y="43" width="2" height="6" fill="#2b1d14" />
      <rect x="72" y="43" width="2" height="6" fill="#2b1d14" />
      <rect x="8" y="49" width="2" height="4" fill="#2b1d14" />
      <rect x="70" y="49" width="2" height="4" fill="#2b1d14" />
      <rect x="10" y="53" width="4" height="2" fill="#2b1d14" />
      <rect x="66" y="53" width="4" height="2" fill="#2b1d14" />
      <rect x="14" y="55" width="4" height="2" fill="#2b1d14" />
      <rect x="62" y="55" width="4" height="2" fill="#2b1d14" />
      <rect x="18" y="57" width="4" height="2" fill="#2b1d14" />
      <rect x="58" y="57" width="4" height="2" fill="#2b1d14" />
      <rect x="22" y="59" width="36" height="2" fill="#2b1d14" />
    </svg>
  );
}

function PixelShakeIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      className="pixel-art w-4 h-4 shrink-0"
      aria-hidden="true"
    >
      {/* Motion lines */}
      <rect x="0" y="5" width="2" height="1" fill="#2b1d14" />
      <rect x="1" y="8" width="2" height="1" fill="#2b1d14" />
      <rect x="14" y="5" width="2" height="1" fill="#2b1d14" />
      <rect x="13" y="8" width="2" height="1" fill="#2b1d14" />
      {/* Mini bowl */}
      <rect x="4" y="4" width="8" height="1" fill="#2b1d14" />
      <rect x="3" y="5" width="1" height="5" fill="#2b1d14" />
      <rect x="12" y="5" width="1" height="5" fill="#2b1d14" />
      <rect x="4" y="10" width="2" height="2" fill="#2b1d14" />
      <rect x="10" y="10" width="2" height="2" fill="#2b1d14" />
      <rect x="6" y="12" width="4" height="1" fill="#2b1d14" />
      <rect x="4" y="5" width="8" height="5" fill="#d8ecf8" />
      <rect x="5" y="10" width="6" height="2" fill="#b8d9ec" />
      <rect x="5" y="7" width="3" height="2" fill="#ffffff" />
      <rect x="8" y="8" width="3" height="2" fill="#f3e3c3" />
    </svg>
  );
}

function PixelHandIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      className="pixel-art w-4 h-4 shrink-0"
      aria-hidden="true"
    >
      {/* Outline */}
      <rect x="5" y="1" width="2" height="1" fill="#2b1d14" />
      <rect x="4" y="2" width="1" height="5" fill="#2b1d14" />
      <rect x="7" y="2" width="1" height="3" fill="#2b1d14" />
      <rect x="8" y="4" width="2" height="1" fill="#2b1d14" />
      <rect x="10" y="5" width="2" height="1" fill="#2b1d14" />
      <rect x="12" y="6" width="1" height="5" fill="#2b1d14" />
      <rect x="2" y="6" width="2" height="1" fill="#2b1d14" />
      <rect x="1" y="7" width="1" height="2" fill="#2b1d14" />
      <rect x="2" y="9" width="2" height="2" fill="#2b1d14" />
      <rect x="4" y="11" width="1" height="2" fill="#2b1d14" />
      <rect x="11" y="11" width="1" height="2" fill="#2b1d14" />
      <rect x="5" y="13" width="6" height="1" fill="#2b1d14" />
      {/* Warm hand fill */}
      <rect x="5" y="2" width="2" height="5" fill="#fbf4e4" />
      <rect x="7" y="5" width="3" height="2" fill="#fbf4e4" />
      <rect x="10" y="6" width="2" height="2" fill="#fbf4e4" />
      <rect x="2" y="7" width="2" height="2" fill="#fbf4e4" />
      <rect x="4" y="7" width="8" height="4" fill="#fbf4e4" />
      <rect x="5" y="11" width="6" height="2" fill="#e6d2b1" />
      {/* Finger crease pixels */}
      <rect x="7" y="6" width="1" height="2" fill="#5c4030" />
      <rect x="9" y="6" width="1" height="2" fill="#5c4030" />
    </svg>
  );
}

/** Layer 3: Front translucent glass sheen, diagonal pixel reflections, 3/4 front oval rim lip */
function FishbowlFrontGlassSvg() {
  return (
    <svg
      viewBox="0 0 80 68"
      shapeRendering="crispEdges"
      className="pixel-art w-full h-full block pointer-events-none"
      aria-hidden="true"
    >
      {/* Subtle front pale glass overlay */}
      <rect x="10" y="22" width="60" height="22" fill="rgba(235, 247, 255, 0.14)" />
      <rect x="14" y="44" width="52" height="10" fill="rgba(220, 240, 252, 0.18)" />

      {/* Front 3/4 oval rim lip (curves slightly lower than back rim) */}
      <rect x="16" y="9" width="4" height="2" fill="rgba(255, 255, 255, 0.72)" />
      <rect x="60" y="9" width="4" height="2" fill="rgba(255, 255, 255, 0.72)" />
      <rect x="20" y="10" width="40" height="2" fill="rgba(255, 255, 255, 0.74)" />
      <rect x="20" y="12" width="40" height="1" fill="rgba(79, 125, 166, 0.62)" />
      <rect x="18" y="11" width="2" height="1" fill="rgba(43, 29, 20, 0.45)" />
      <rect x="60" y="11" width="2" height="1" fill="rgba(43, 29, 20, 0.45)" />
      <rect x="22" y="13" width="36" height="1" fill="rgba(255, 255, 255, 0.35)" />

      {/* Crisp stepped diagonal pixel glare on left glass wall */}
      <rect x="14" y="19" width="3" height="2" fill="rgba(255, 255, 255, 0.78)" />
      <rect x="11" y="22" width="3" height="4" fill="rgba(255, 255, 255, 0.78)" />
      <rect x="9" y="27" width="3" height="8" fill="rgba(255, 255, 255, 0.72)" />
      <rect x="10" y="36" width="2" height="5" fill="rgba(255, 255, 255, 0.55)" />
      <rect x="14" y="42" width="2" height="3" fill="rgba(255, 255, 255, 0.5)" />

      {/* Secondary small reflection right wall */}
      <rect x="65" y="25" width="2" height="5" fill="rgba(255, 255, 255, 0.48)" />
      <rect x="64" y="32" width="2" height="2" fill="rgba(255, 255, 255, 0.38)" />

      {/* Subtle diagonal glass streak */}
      <rect x="24" y="21" width="4" height="2" fill="rgba(255, 255, 255, 0.3)" />
      <rect x="21" y="24" width="4" height="2" fill="rgba(255, 255, 255, 0.22)" />
    </svg>
  );
}

export const BowlVisual: React.FC<BowlVisualProps> = ({
  slipCount,
  mode = 'drawing',
  canInteract,
  canDraw,
  activePickerName,
  shakeCount,
  isPulseShaking,
  shakerName,
  remoteDrag,
  soundEnabled,
  isDropTargetActive = false,
  recentDropLabel = null,
  dropZoneRef,
  onToggleSound,
  onDragEmit,
  onTriggerMix,
  onDraw,
}) => {
  const isOpenMode = mode === 'open';
  const effectiveInteract = !isOpenMode && canInteract;
  const effectiveDraw = !isOpenMode && canDraw;
  const visibleSlips = Math.min(slipCount, 12);

  const [toolMode, setToolMode] = useState<BowlToolMode>('shake');
  const [isDraggingLocal, setIsDraggingLocal] = useState(false);
  const [localOffset, setLocalOffset] = useState({ dx: 0, dy: 0, tilt: 0 });
  const [hoveredSlipIndex, setHoveredSlipIndex] = useState<number | null>(null);
  const [stagedSlip, setStagedSlip] = useState<StagedSlip | null>(null);
  const [isConfirmingDraw, setIsConfirmingDraw] = useState(false);
  const [draggingOutSlip, setDraggingOutSlip] = useState<DraggingOutSlip | null>(null);
  const [draggingBackPos, setDraggingBackPos] = useState<{ x: number; y: number } | null>(null);
  const [isOverBowlReturn, setIsOverBowlReturn] = useState(false);
  const [slipsRender, setSlipsRender] = useState<SlipPhysics[]>(() =>
    createInitialSlips(visibleSlips)
  );

  const isPickMode = effectiveDraw && toolMode === 'pick';
  const isShakeMode = effectiveInteract && toolMode === 'shake';
  const isTrayVisible = effectiveDraw && Boolean(stagedSlip || draggingOutSlip);

  const slipsRef = useRef<SlipPhysics[]>(slipsRender);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);
  const confirmTimerRef = useRef<number | null>(null);
  const localBowlStageRef = useRef<HTMLDivElement | null>(null);
  const trayRef = useRef<HTMLDivElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const stagedSlipRef = useRef<StagedSlip | null>(null);
  const isConfirmingRef = useRef(false);
  const draggingOutSlipRef = useRef<DraggingOutSlip | null>(null);
  const trayDragPointerIdRef = useRef<number | null>(null);
  const wasShakingRef = useRef(false);

  const pointerActiveRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const startPosRef = useRef({ x: 0, y: 0 });
  const lastPosRef = useRef({ x: 0, y: 0 });
  const totalMovedRef = useRef(0);
  const accumShakeRef = useRef(0);
  const startedOnSlipIndexRef = useRef<number | null>(null);
  const lastEmitAtRef = useRef(0);
  const lastMixAtRef = useRef(0);
  const lastRemotePosRef = useRef({ dx: 0, dy: 0 });

  const setStagedSlipSync = useCallback((next: StagedSlip | null) => {
    stagedSlipRef.current = next;
    setStagedSlip(next);
  }, []);

  const setBowlStageNode = useCallback(
    (node: HTMLDivElement | null) => {
      localBowlStageRef.current = node;
      if (dropZoneRef && 'current' in dropZoneRef) {
        (dropZoneRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
      }
    },
    [dropZoneRef]
  );

  // Cleanup animation frame and confirm timer on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    };
  }, []);

  const stepPhysics = useCallback((now: number) => {
    const dt = Math.min(0.032, Math.max(0.008, (now - lastFrameRef.current) / 1000 || 0.016));
    lastFrameRef.current = now;

    const slips = slipsRef.current;
    let totalEnergy = 0;

    for (let i = 0; i < slips.length; i++) {
      const s = slips[i];
      s.vy += GRAVITY * dt;
      s.vx *= DAMPING;
      s.vy *= DAMPING;
      s.vAngle *= 0.94;

      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.angle += s.vAngle * dt;

      // Elliptical inner wall collision (allow slips spawned above the rim to fall cleanly in)
      const rx = INNER_RX - SLIP_HALF_X;
      const ry = INNER_RY - SLIP_HALF_Y;
      const isEnteringFromTop = s.y < -ry && s.vy >= 0 && Math.abs(s.x) <= rx * 0.9;
      if (!isEnteringFromTop) {
        const nx = s.x / rx;
        const ny = s.y / ry;
        const distSq = nx * nx + ny * ny;

        if (distSq > 1) {
          const dist = Math.sqrt(distSq);
          const cx = nx / dist;
          const cy = ny / dist;
          s.x = cx * rx;
          s.y = cy * ry;

          // Compute outward unit normal on ellipse
          const gX = cx / rx;
          const gY = cy / ry;
          const gLen = Math.hypot(gX, gY) || 1;
          const unx = gX / gLen;
          const uny = gY / gLen;

          const vn = s.vx * unx + s.vy * uny;
          if (vn > 0) {
            s.vx -= (1 + RESTITUTION) * vn * unx;
            s.vy -= (1 + RESTITUTION) * vn * uny;
            // Damp spin on floor impact
            if (uny > 0.6) {
              s.vx *= 0.88;
              s.vAngle *= 0.8;
            }
          }
        }
      }

      // Keep slips from exiting through bottom flat edge visually
      if (s.y > ry) {
        s.y = ry;
        if (s.vy > 0) s.vy *= -RESTITUTION * 0.6;
      }

      totalEnergy += Math.abs(s.vx) + Math.abs(s.vy) + Math.abs(s.vAngle) * 0.3;
    }

    // Gentle pairwise slip separation (softer vertically so slips pile naturally at the bottom)
    for (let i = 0; i < slips.length; i++) {
      for (let j = i + 1; j < slips.length; j++) {
        const a = slips[i];
        const b = slips[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.001;
        const minDist = 26;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.14;
          const px = (dx / dist) * push;
          const py = (dy / dist) * push * 0.4;
          a.x -= px;
          a.y -= py;
          b.x += px;
          b.y += py;
        }
      }
    }

    setSlipsRender(slips.map((s) => ({ ...s })));

    if (totalEnergy > 14 || pointerActiveRef.current) {
      rafRef.current = requestAnimationFrame(stepPhysics);
    } else {
      rafRef.current = null;
    }
  }, []);

  const wakePhysics = useCallback(() => {
    if (rafRef.current === null) {
      lastFrameRef.current = performance.now();
      rafRef.current = requestAnimationFrame(stepPhysics);
    }
  }, [stepPhysics]);

  // Sync physics array length when slip count changes (animate new drops falling through top rim)
  useEffect(() => {
    const current = slipsRef.current;
    if (current.length === visibleSlips) return;
    if (visibleSlips < current.length) {
      const next = current.slice(0, visibleSlips);
      slipsRef.current = next;
      setSlipsRender([...next]);
    } else {
      if (prefersReducedMotion()) {
        const next = createInitialSlips(visibleSlips);
        slipsRef.current = next;
        setSlipsRender([...next]);
        return;
      }
      const added: SlipPhysics[] = [];
      for (let i = current.length; i < visibleSlips; i++) {
        const dropIdx = i - current.length;
        added.push({
          id: i,
          x: (Math.random() - 0.5) * 36,
          y: -76 - dropIdx * 16,
          vx: (Math.random() - 0.5) * 48,
          vy: 130,
          angle: RESTING_ANGLES[i % RESTING_ANGLES.length],
          vAngle: (Math.random() - 0.5) * 190,
          paletteIndex: i % SLIP_PALETTES.length,
        });
      }
      const next = [...current, ...added];
      slipsRef.current = next;
      setSlipsRender([...next]);
      wakePhysics();
    }
  }, [visibleSlips, wakePhysics]);

  const impulseSlips = useCallback(
    (ix: number, iy: number, swirlStrength = 1) => {
      const slips = slipsRef.current;
      for (let i = 0; i < slips.length; i++) {
        const s = slips[i];
        const jitterX = (Math.random() - 0.5) * 90 * swirlStrength;
        const jitterY = (Math.random() - 0.5) * 70 * swirlStrength;
        // Tangential swirl torque around bowl center
        const swirlDir = ix >= 0 ? 1 : -1;
        const tangentX = -s.y * 2.2 * swirlDir * swirlStrength;
        const tangentY = s.x * 1.9 * swirlDir * swirlStrength;

        s.vx = clamp(s.vx + ix + tangentX + jitterX, -420, 420);
        s.vy = clamp(s.vy + iy + tangentY + jitterY - 45 * swirlStrength, -420, 420);
        s.vAngle = clamp(s.vAngle + (Math.random() - 0.5) * 420 * swirlStrength + ix * 0.8, -520, 520);
      }
      wakePhysics();
    },
    [wakePhysics]
  );

  // Swirl papers when server broadcasts a shake pulse
  useEffect(() => {
    if (isPulseShaking) {
      impulseSlips((Math.random() > 0.5 ? 1 : -1) * 190, -140, 1.35);
    }
  }, [isPulseShaking, shakeCount, impulseSlips]);

  // Swirl papers live for waiting players during remote dragging
  useEffect(() => {
    if (canInteract || !remoteDrag?.isDragging) {
      lastRemotePosRef.current = { dx: 0, dy: 0 };
      return;
    }
    const rdx = remoteDrag.dx - lastRemotePosRef.current.dx;
    const rdy = remoteDrag.dy - lastRemotePosRef.current.dy;
    lastRemotePosRef.current = { dx: remoteDrag.dx, dy: remoteDrag.dy };

    if (Math.hypot(rdx, rdy) > 0.02) {
      impulseSlips(-rdx * 360, -rdy * 260, 0.9);
    }
  }, [canInteract, remoteDrag, impulseSlips]);

  const returnSlipToBowl = useCallback(
    (slipId: number) => {
      const s = slipsRef.current.find((item) => item.id === slipId);
      if (!s) return;
      if (prefersReducedMotion()) {
        const rx = INNER_RX - SLIP_HALF_X;
        const ry = INNER_RY - SLIP_HALF_Y;
        s.x = clamp(s.x, -rx, rx);
        s.y = clamp(s.y, 18, ry);
        s.vx = 0;
        s.vy = 0;
        s.vAngle = 0;
        setSlipsRender(slipsRef.current.map((item) => ({ ...item })));
        return;
      }
      s.x = (Math.random() - 0.5) * 36;
      s.y = -66;
      s.vx = (Math.random() - 0.5) * 44;
      s.vy = 115;
      s.angle = RESTING_ANGLES[s.id % RESTING_ANGLES.length];
      s.vAngle = (Math.random() - 0.5) * 150;
      setSlipsRender(slipsRef.current.map((item) => ({ ...item })));
      wakePhysics();
    },
    [wakePhysics]
  );

  const stageSlipById = useCallback(
    (slipId: number) => {
      if (!effectiveDraw || isConfirmingRef.current) return;
      const target = slipsRef.current.find((item) => item.id === slipId);
      if (!target) return;

      const prev = stagedSlipRef.current;
      if (prev && prev.id !== target.id) {
        returnSlipToBowl(prev.id);
      }

      setHoveredSlipIndex(null);
      setStagedSlipSync({ id: target.id, paletteIndex: target.paletteIndex });

      requestAnimationFrame(() => {
        confirmBtnRef.current?.focus({ preventScroll: true });
      });
    },
    [effectiveDraw, returnSlipToBowl, setStagedSlipSync]
  );

  const handlePutBack = useCallback(() => {
    const current = stagedSlipRef.current;
    if (!current || isConfirmingRef.current) return;
    setStagedSlipSync(null);
    returnSlipToBowl(current.id);
  }, [returnSlipToBowl, setStagedSlipSync]);

  const handleConfirmStagedSlip = useCallback(() => {
    if (!effectiveDraw || !stagedSlipRef.current || isConfirmingRef.current) return;
    isConfirmingRef.current = true;
    setIsConfirmingDraw(true);

    if (prefersReducedMotion()) {
      setStagedSlipSync(null);
      setIsConfirmingDraw(false);
      isConfirmingRef.current = false;
      onDraw();
      return;
    }

    if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = window.setTimeout(() => {
      confirmTimerRef.current = null;
      setStagedSlipSync(null);
      setIsConfirmingDraw(false);
      isConfirmingRef.current = false;
      onDraw();
    }, PICK_ANIM_DURATION_MS);
  }, [effectiveDraw, onDraw, setStagedSlipSync]);

  // Safety auto-clear when turn ends, timer expires, active picker changes, or bowl empties
  useEffect(() => {
    if (!effectiveDraw || slipCount === 0) {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
      setToolMode('shake');
      setStagedSlipSync(null);
      setIsConfirmingDraw(false);
      isConfirmingRef.current = false;
      draggingOutSlipRef.current = null;
      setDraggingOutSlip(null);
      setDraggingBackPos(null);
      setIsOverBowlReturn(false);
      trayDragPointerIdRef.current = null;
      wasShakingRef.current = false;
    }
  }, [effectiveDraw, activePickerName, slipCount, setStagedSlipSync]);

  // Clear staged slip if slip count shrunk below its id
  useEffect(() => {
    if (stagedSlip && !slipsRef.current.some((item) => item.id === stagedSlip.id)) {
      setStagedSlipSync(null);
    }
  }, [stagedSlip, visibleSlips, setStagedSlipSync]);

  // Global keyboard shortcuts while a slip is staged in the Confirmation Tray
  useEffect(() => {
    if (!stagedSlip || !effectiveDraw || isConfirmingDraw) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handlePutBack();
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.tagName === 'BUTTON' ||
            target.closest('button') !== null)
        ) {
          return;
        }
        e.preventDefault();
        handleConfirmStagedSlip();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stagedSlip, effectiveDraw, isConfirmingDraw, handlePutBack, handleConfirmStagedSlip]);

  const handleSelectToolMode = useCallback(
    (nextMode: BowlToolMode) => {
      if (isConfirmingRef.current) return;
      if (nextMode === 'shake' && stagedSlipRef.current) {
        handlePutBack();
      }
      setHoveredSlipIndex(null);
      setToolMode(nextMode);
    },
    [handlePutBack]
  );

  const finishDrag = useCallback(
    (target: HTMLElement, pointerId: number, allowTapDraw: boolean) => {
      if (!pointerActiveRef.current) return;
      pointerActiveRef.current = false;
      pointerIdRef.current = null;
      setIsDraggingLocal(false);
      setLocalOffset({ dx: 0, dy: 0, tilt: 0 });

      try {
        if (target.hasPointerCapture(pointerId)) {
          target.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore if capture was already released
      }

      if (wasShakingRef.current) {
        onDragEmit({ dx: 0, dy: 0, tilt: 0, isDragging: false });
      }
      wasShakingRef.current = false;

      if (draggingOutSlipRef.current !== null) {
        const dragged = draggingOutSlipRef.current;
        draggingOutSlipRef.current = null;
        setDraggingOutSlip(null);
        if (allowTapDraw && dragged.overTray && effectiveDraw) {
          stageSlipById(dragged.id);
        } else {
          returnSlipToBowl(dragged.id);
        }
      } else if (
        allowTapDraw &&
        toolMode === 'pick' &&
        startedOnSlipIndexRef.current !== null &&
        totalMovedRef.current < TAP_MAX_DIST_PX &&
        effectiveDraw
      ) {
        stageSlipById(startedOnSlipIndexRef.current);
      }

      startedOnSlipIndexRef.current = null;
      totalMovedRef.current = 0;
    },
    [effectiveDraw, onDragEmit, returnSlipToBowl, stageSlipById, toolMode]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!effectiveInteract || isConfirmingRef.current) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    const target = e.target as HTMLElement;
    const slipEl = target.closest<HTMLElement>('[data-slip="true"]');
    const slipIdx = slipEl ? Number(slipEl.dataset.slipIndex) : null;

    if (toolMode === 'pick') {
      if (!effectiveDraw || slipIdx === null || Number.isNaN(slipIdx)) return;
      pointerActiveRef.current = true;
      pointerIdRef.current = e.pointerId;
      startPosRef.current = { x: e.clientX, y: e.clientY };
      lastPosRef.current = { x: e.clientX, y: e.clientY };
      totalMovedRef.current = 0;
      accumShakeRef.current = 0;
      startedOnSlipIndexRef.current = slipIdx;
      wasShakingRef.current = false;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Safe fallback if pointer capture is unsupported
      }
      return;
    }

    pointerActiveRef.current = true;
    pointerIdRef.current = e.pointerId;
    startPosRef.current = { x: e.clientX, y: e.clientY };
    lastPosRef.current = { x: e.clientX, y: e.clientY };
    totalMovedRef.current = 0;
    accumShakeRef.current = 0;
    startedOnSlipIndexRef.current = null;
    wasShakingRef.current = true;
    setIsDraggingLocal(true);

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Safe fallback if pointer capture is unsupported
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!effectiveInteract || !pointerActiveRef.current || pointerIdRef.current !== e.pointerId) return;

    const stepX = e.clientX - lastPosRef.current.x;
    const stepY = e.clientY - lastPosRef.current.y;
    lastPosRef.current = { x: e.clientX, y: e.clientY };

    const stepDist = Math.hypot(stepX, stepY);
    totalMovedRef.current += stepDist;
    accumShakeRef.current += stepDist;

    // Pick mode: dragging a folded slip reveals the side confirmation tray
    if (toolMode === 'pick') {
      if (startedOnSlipIndexRef.current !== null && effectiveDraw && !isConfirmingRef.current) {
        if (draggingOutSlipRef.current !== null || totalMovedRef.current >= TAP_MAX_DIST_PX) {
          const slipObj = slipsRef.current.find((item) => item.id === startedOnSlipIndexRef.current);
          if (slipObj) {
            const overTray = isPointOverRect(e.clientX, e.clientY, trayRef.current, 28);
            if (draggingOutSlipRef.current === null) {
              setHoveredSlipIndex(null);
            }
            const nextDrag: DraggingOutSlip = {
              id: slipObj.id,
              paletteIndex: slipObj.paletteIndex,
              x: e.clientX,
              y: e.clientY,
              overTray,
            };
            draggingOutSlipRef.current = nextDrag;
            setDraggingOutSlip(nextDrag);
          }
        }
      }
      return;
    }

    const rawDx = e.clientX - startPosRef.current.x;
    const rawDy = e.clientY - startPosRef.current.y;
    const dx = clamp(rawDx / MAX_OFFSET_X, -1, 1);
    const dy = clamp(rawDy / MAX_OFFSET_Y, -1, 1);
    const tilt = clamp(stepX / 16 + dx * 0.45, -1, 1);

    setLocalOffset({ dx, dy, tilt });

    if (stepDist > 1.5) {
      // Inertial force pushes slips opposite to bowl motion & swirls them
      impulseSlips(-stepX * 14, -stepY * 12, clamp(stepDist / 24, 0.35, 1.3));
    }

    const now = Date.now();
    if (now - lastEmitAtRef.current >= DRAG_EMIT_INTERVAL_MS) {
      lastEmitAtRef.current = now;
      onDragEmit({ dx, dy, tilt, isDragging: true });
    }

    if (
      accumShakeRef.current >= SHAKE_THRESHOLD_PX &&
      now - lastMixAtRef.current >= MIX_COOLDOWN_MS
    ) {
      accumShakeRef.current = 0;
      lastMixAtRef.current = now;
      onTriggerMix();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    finishDrag(e.currentTarget, e.pointerId, true);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    finishDrag(e.currentTarget, e.pointerId, false);
  };

  // Drag staged slip from the Confirmation Tray back into the fishbowl
  const handleTraySlipPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stagedSlip || !effectiveDraw || isConfirmingRef.current) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    trayDragPointerIdRef.current = e.pointerId;
    setDraggingBackPos({ x: e.clientX, y: e.clientY });
    setIsOverBowlReturn(isPointOverRect(e.clientX, e.clientY, localBowlStageRef.current, 24));

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Safe fallback if pointer capture is unsupported
    }
  };

  const handleTraySlipPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (trayDragPointerIdRef.current !== e.pointerId) return;
    setDraggingBackPos({ x: e.clientX, y: e.clientY });
    setIsOverBowlReturn(isPointOverRect(e.clientX, e.clientY, localBowlStageRef.current, 24));
  };

  const handleTraySlipPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (trayDragPointerIdRef.current !== e.pointerId) return;
    const shouldReturn = isPointOverRect(e.clientX, e.clientY, localBowlStageRef.current, 24);
    trayDragPointerIdRef.current = null;
    setDraggingBackPos(null);
    setIsOverBowlReturn(false);

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if already released
    }

    if (shouldReturn) {
      handlePutBack();
    }
  };

  const handleTraySlipPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (trayDragPointerIdRef.current !== e.pointerId) return;
    trayDragPointerIdRef.current = null;
    setDraggingBackPos(null);
    setIsOverBowlReturn(false);

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if already released
    }
  };

  const handleShakeButton = () => {
    impulseSlips((Math.random() > 0.5 ? 1 : -1) * 240, -190, 1.6);
    onTriggerMix();
  };

  const handlePickRandomButton = () => {
    if (!effectiveDraw || isConfirmingRef.current) return;
    if (visibleSlips === 0) {
      onDraw();
      return;
    }
    const available = slipsRef.current;
    const candidates =
      available.length > 1 && stagedSlip
        ? available.filter((item) => item.id !== stagedSlip.id)
        : available;
    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    if (chosen) {
      setToolMode('pick');
      stageSlipById(chosen.id);
    }
  };

  const activeRemote = !effectiveInteract && remoteDrag?.isDragging ? remoteDrag : null;
  const renderDx = isShakeMode ? localOffset.dx : (activeRemote?.dx ?? 0);
  const renderDy = isShakeMode ? localOffset.dy : (activeRemote?.dy ?? 0);
  const renderTilt = isShakeMode ? localOffset.tilt : (activeRemote?.tilt ?? 0);
  const isActivelyMoving =
    (isDraggingLocal && !draggingOutSlip) || Boolean(activeRemote) || isPulseShaking;

  const bowlTransform = `translate3d(${(renderDx * MAX_OFFSET_X).toFixed(1)}px, ${(renderDy * MAX_OFFSET_Y).toFixed(1)}px, 0) rotate(${(renderTilt * MAX_TILT_DEG).toFixed(1)}deg)`;

  let statusBadge: string | null = null;
  if (isOpenMode) {
    if (isDropTargetActive) {
      statusBadge = 'DROP SLIP HERE!';
    } else if (recentDropLabel) {
      statusBadge = recentDropLabel;
    } else if (slipCount === 0) {
      statusBadge = 'WAITING FOR SLIPS';
    } else {
      statusBadge = `${slipCount} ${slipCount === 1 ? 'SLIP' : 'SLIPS'} IN BOWL`;
    }
  } else if (isConfirmingDraw) {
    statusBadge = 'OPENING SLIP...';
  } else if (draggingOutSlip) {
    statusBadge = draggingOutSlip.overTray ? 'DROP ON TRAY!' : 'DRAG TO SIDE TRAY';
  } else if (draggingBackPos) {
    statusBadge = isOverBowlReturn ? 'RELEASE TO PUT BACK!' : 'DRAG BACK TO BOWL';
  } else if (activeRemote) {
    statusBadge = `${activeRemote.pickerName} is mixing...`;
  } else if (shakerName && isPulseShaking) {
    statusBadge = `${shakerName} shook the bowl!`;
  } else if (stagedSlip) {
    statusBadge = 'CONFIRM OR PUT BACK';
  } else if (isDraggingLocal) {
    statusBadge = 'MIXING...';
  } else if (isPickMode) {
    statusBadge = 'PICK MODE — GRAB A SLIP!';
  } else if (effectiveInteract) {
    statusBadge = 'DRAG BOWL TO SHAKE';
  } else if (activePickerName) {
    statusBadge = `Waiting for ${activePickerName}...`;
  }

  const bowlSlipsToRender = slipsRender.filter(
    (s) => s.id !== stagedSlip?.id && s.id !== draggingOutSlip?.id
  );

  return (
    <div className="relative flex flex-col items-center justify-center py-2 select-none">
      {/* Floating folded pixel slip while dragging out of the bowl or back from the tray */}
      {draggingOutSlip && (
        <div
          style={{
            left: draggingOutSlip.x,
            top: draggingOutSlip.y,
            transform: 'translate(-50%, -50%) rotate(-6deg) scale(1.12)',
          }}
          className="fixed z-50 pointer-events-none"
          aria-hidden="true"
        >
          <PixelPaperSlip
            paletteIndex={draggingOutSlip.paletteIndex}
            isHovered={draggingOutSlip.overTray}
          />
        </div>
      )}
      {draggingBackPos && stagedSlip && (
        <div
          style={{
            left: draggingBackPos.x,
            top: draggingBackPos.y,
            transform: 'translate(-50%, -50%) rotate(6deg) scale(1.1)',
          }}
          className="fixed z-50 pointer-events-none"
          aria-hidden="true"
        >
          <PixelPaperSlip paletteIndex={stagedSlip.paletteIndex} isHovered={isOverBowlReturn} />
        </div>
      )}

      {/* Top HUD Bar */}
      <div className="w-full flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          {statusBadge && (
            <span
              className={`pixel-badge inline-block px-2.5 py-1 font-pixel-display text-[9px] sm:text-[10px] leading-snug ${
                isDropTargetActive ||
                recentDropLabel ||
                isActivelyMoving ||
                isConfirmingDraw ||
                Boolean(draggingOutSlip) ||
                Boolean(draggingBackPos)
                  ? 'bg-[#f2c17d] text-[#2b1d14] animate-rustle-flash'
                  : stagedSlip || isPickMode
                    ? 'bg-[#4e8a5b] text-[#fbf4e4]'
                    : effectiveInteract
                      ? 'bg-[#d97736] text-[#fbf4e4]'
                      : 'bg-[#f3e3c3] text-[#5c4030]'
              }`}
            >
              {statusBadge}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!isOpenMode && (
            <span className="border-2 border-[#2b1d14]/30 bg-[#fffdf7]/80 px-2.5 py-1 font-pixel-display text-[8px] sm:text-[9px] text-[#5c4030]">
              SHAKES: {shakeCount}
            </span>
          )}
          <button
            type="button"
            onClick={onToggleSound}
            className="pixel-btn-sm bg-[#f3e3c3] px-2.5 text-[10px] font-bold text-[#2b1d14]"
            title={soundEnabled ? 'Mute sound effects' : 'Enable sound effects'}
          >
            {soundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            <span>{soundEnabled ? 'SFX' : 'OFF'}</span>
          </button>
        </div>
      </div>

      {/* Compact Shake / Pick (Hand) Tool Toggle */}
      {effectiveInteract && (
        <div
          role="group"
          aria-label="Bowl tool mode"
          className="inline-flex items-stretch border-2 border-[#2b1d14] shadow-[3px_3px_0_#2b1d14] bg-[#fbf4e4] mb-3"
        >
          <button
            type="button"
            aria-pressed={toolMode === 'shake'}
            disabled={isConfirmingDraw}
            onClick={() => handleSelectToolMode('shake')}
            className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 font-pixel-display text-[9px] sm:text-[10px] cursor-pointer transition-colors border-r-2 border-[#2b1d14] disabled:opacity-50 ${
              toolMode === 'shake'
                ? 'bg-[#f2c17d] text-[#2b1d14]'
                : 'bg-[#fbf4e4] text-[#7a5c46] hover:bg-[#f3e3c3]'
            }`}
          >
            <PixelShakeIcon />
            <span>Shake</span>
          </button>
          <button
            type="button"
            aria-pressed={toolMode === 'pick'}
            disabled={!effectiveDraw || isConfirmingDraw}
            onClick={() => handleSelectToolMode('pick')}
            className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 font-pixel-display text-[9px] sm:text-[10px] cursor-pointer transition-colors disabled:opacity-50 ${
              toolMode === 'pick'
                ? 'bg-[#4e8a5b] text-[#fbf4e4]'
                : 'bg-[#fbf4e4] text-[#7a5c46] hover:bg-[#f3e3c3]'
            }`}
          >
            <PixelHandIcon />
            <span>Pick</span>
          </button>
        </div>
      )}

      {/* Bowl Stage + Slide-In Side Confirmation Tray */}
      <div className="w-full flex flex-col sm:flex-row items-center justify-center gap-4 py-1">
        {/* Interactive See-Through Pixel Fishbowl Stage */}
        <div
          ref={setBowlStageNode}
          style={{ touchAction: isOpenMode ? 'auto' : 'none' }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          className={`relative shrink-0 w-full ${
            isTrayVisible ? 'max-w-[290px]' : 'max-w-sm'
          } ${isOpenMode ? 'h-56 sm:h-64' : 'h-60 sm:h-68'} flex items-center justify-center overflow-visible transition-colors ${
            isDropTargetActive
              ? 'border-2 border-dashed border-[#d97736] bg-[#f2c17d]/30'
              : isOverBowlReturn
                ? 'border-2 border-dashed border-[#4f7da6] bg-[#d8ecf8]/30'
                : ''
          } ${
            effectiveInteract
              ? isPickMode
                ? 'cursor-pixel-hand'
                : isDraggingLocal && !draggingOutSlip
                  ? 'cursor-grabbing'
                  : 'cursor-grab'
              : 'cursor-default'
          }`}
          aria-label={
            isPickMode
              ? 'Pick mode: tap or drag any folded paper slip onto the side confirmation tray'
              : effectiveInteract
                ? 'Shake mode: drag the fishbowl to shake and swirl the papers'
                : 'See-through glass mixing fishbowl'
          }
        >
          <div
            style={{
              transform:
                isPulseShaking && (!isDraggingLocal || Boolean(draggingOutSlip)) && !activeRemote
                  ? undefined
                  : bowlTransform,
              transition:
                isDraggingLocal && !draggingOutSlip
                  ? 'none'
                  : activeRemote
                    ? 'transform 70ms linear'
                    : 'transform 240ms cubic-bezier(0.22, 1.4, 0.36, 1)',
            }}
            className={`relative w-[240px] h-[204px] sm:w-[272px] sm:h-[231px] ${
              isPulseShaking && (!isDraggingLocal || Boolean(draggingOutSlip)) && !activeRemote
                ? 'animate-bowl-shake'
                : ''
            }`}
          >
            {/* LAYER 1: Back Glass Wall */}
            <div className="absolute inset-0 z-10 pointer-events-none">
              <FishbowlBackSvg />
            </div>

            {/* LAYER 2: Swirling Folded Paper Slips Inside the Fishbowl */}
            <div className="absolute inset-0 z-20 flex items-center justify-center pt-5">
              {bowlSlipsToRender.map((s) => {
                const isHoveredThis =
                  hoveredSlipIndex === s.id && isPickMode && !isConfirmingDraw && !draggingOutSlip;
                const tx = Math.round(s.x);
                const ty = Math.round(s.y);
                const snappedRot = Math.round(s.angle / 15) * 15;
                const scale = isHoveredThis ? 1.14 : 1;

                return (
                  <button
                    key={s.id}
                    type="button"
                    data-slip="true"
                    data-slip-index={s.id}
                    disabled={!isPickMode || isConfirmingDraw}
                    tabIndex={isPickMode ? 0 : -1}
                    aria-label={
                      isPickMode ? `Pick folded paper slip ${s.id + 1}` : undefined
                    }
                    onMouseEnter={() => {
                      if (isPickMode && !isConfirmingDraw) {
                        setHoveredSlipIndex(s.id);
                      }
                    }}
                    onMouseLeave={() => {
                      setHoveredSlipIndex((prev) => (prev === s.id ? null : prev));
                    }}
                    onKeyDown={(e) => {
                      if (!isPickMode || isConfirmingDraw) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        stageSlipById(s.id);
                        return;
                      }
                      if (
                        e.key === 'ArrowRight' ||
                        e.key === 'ArrowDown' ||
                        e.key === 'ArrowLeft' ||
                        e.key === 'ArrowUp'
                      ) {
                        const buttons = Array.from(
                          localBowlStageRef.current?.querySelectorAll<HTMLButtonElement>(
                            'button[data-slip="true"]:not(:disabled)'
                          ) ?? []
                        );
                        const idx = buttons.indexOf(e.currentTarget);
                        if (idx === -1 || buttons.length === 0) return;
                        e.preventDefault();
                        const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
                        const nextBtn = buttons[(idx + dir + buttons.length) % buttons.length];
                        nextBtn?.focus();
                      }
                    }}
                    style={{
                      transform: `translate3d(${tx}px, ${ty}px, 0) rotate(${snappedRot}deg) scale(${scale})`,
                      transition: 'transform 60ms linear',
                      zIndex: isHoveredThis ? 35 : 20 + s.id,
                    }}
                    className={`absolute p-0 border-0 bg-transparent focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f59e0b] ${
                      isPickMode
                        ? 'cursor-pixel-hand pointer-events-auto'
                        : 'cursor-default pointer-events-none'
                    }`}
                  >
                    <PixelPaperSlip paletteIndex={s.paletteIndex} isHovered={isHoveredThis} />
                  </button>
                );
              })}

              {slipCount === 0 && (
                <span className="font-pixel-body text-xs text-[#5c4030] pointer-events-none">
                  Bowl is empty
                </span>
              )}
            </div>

            {/* LAYER 3: Front Translucent Glass Overlay & Reflections (never blocks slip clicks) */}
            <div className="absolute inset-0 z-30 pointer-events-none">
              <FishbowlFrontGlassSvg />
              <div className="absolute inset-x-0 -bottom-2 flex justify-center">
                <span className="font-pixel-display text-[9px] sm:text-[10px] bg-[#fbf4e4]/95 text-[#2b1d14] border-2 border-[#2b1d14] px-2 py-0.5 tracking-tight">
                  {stagedSlip && effectiveDraw
                    ? `${Math.max(0, slipCount - 1)} IN BOWL • 1 ON TRAY`
                    : `${slipCount} ${slipCount === 1 ? 'SLIP' : 'SLIPS'}`}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Slide-In Side Confirmation Tray (revealed only when holding or staging a folded slip) */}
        {isTrayVisible && (
          <div
            ref={trayRef}
            role="region"
            aria-label="Pick confirmation tray"
            className={`animate-tray-slide w-full sm:w-[216px] shrink-0 transition-colors ${
              stagedSlip
                ? 'border-[3px] border-[#2b1d14] shadow-[4px_4px_0_#2b1d14] bg-[#f3e3c3] p-3.5'
                : draggingOutSlip?.overTray
                  ? 'border-2 border-dashed border-[#4e8a5b] bg-[#d9ebd6]/85 p-4'
                  : 'border-2 border-dashed border-[#8a6a4d] bg-[#f3e3c3]/70 p-4'
            }`}
          >
            {!stagedSlip ? (
              <div className="text-center py-6 space-y-2">
                <p className="font-pixel-display text-[9px] text-[#2b1d14] leading-relaxed">
                  {draggingOutSlip?.overTray ? 'RELEASE TO PLACE!' : 'DROP ON TRAY'}
                </p>
                <p className="text-[11px] text-[#6e523d]">
                  Stays folded &amp; unrevealed until you confirm.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-pixel-display text-[9px] text-[#2b1d14]">
                    HOLDING SLIP
                  </span>
                  <span className="border border-[#2b1d14]/40 bg-[#fffdf7] px-1.5 py-0.5 font-pixel-display text-[7px] text-[#6e523d]">
                    FOLDED
                  </span>
                </div>

                <div className="flex flex-col items-center justify-center gap-1.5 py-3 border-2 border-dashed border-[#8a6a4d]/70 bg-[#fbf4e4]/90">
                  <div
                    style={{ touchAction: 'none' }}
                    onPointerDown={handleTraySlipPointerDown}
                    onPointerMove={handleTraySlipPointerMove}
                    onPointerUp={handleTraySlipPointerUp}
                    onPointerCancel={handleTraySlipPointerCancel}
                    className={`${
                      isConfirmingDraw ? 'animate-slip-confirm' : 'animate-tray-pop'
                    } ${
                      isConfirmingDraw
                        ? 'pointer-events-none'
                        : draggingBackPos
                          ? 'opacity-30 cursor-grabbing'
                          : 'cursor-pixel-hand'
                    }`}
                    title="Drag back to the fishbowl to put back"
                  >
                    <PixelPaperSlip
                      paletteIndex={stagedSlip.paletteIndex}
                      isHovered={!isConfirmingDraw}
                    />
                  </div>
                  <p className="text-[10px] text-[#6e523d] text-center px-1">
                    Drag back to bowl to swap
                  </p>
                </div>

                <div className="flex flex-col gap-2">
                  <button
                    ref={confirmBtnRef}
                    type="button"
                    disabled={isConfirmingDraw}
                    onClick={handleConfirmStagedSlip}
                    className="pixel-btn pixel-btn-primary w-full bg-[#4e8a5b] px-3 py-2 font-pixel-display text-[9px] sm:text-[10px] text-[#fbf4e4]"
                  >
                    {isConfirmingDraw ? 'Opening...' : 'Confirm / Open Slip'}
                  </button>
                  <button
                    type="button"
                    disabled={isConfirmingDraw}
                    onClick={handlePutBack}
                    className="pixel-btn-sm min-h-[40px] w-full bg-[#fbf4e4] px-3 font-pixel-display text-[9px] text-[#2b1d14]"
                  >
                    Put Back
                  </button>
                </div>

                <p className="text-[10px] text-[#7a5c46] text-center leading-tight">
                  Enter to open • Esc puts back
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Helper text */}
      <p className="text-[11px] sm:text-xs text-[#6e523d] text-center mt-2 mb-1">
        {isOpenMode
          ? isDropTargetActive
            ? 'Release to drop your slip into the bowl!'
            : 'Slips drop straight in as each player finishes.'
          : isPickMode
            ? stagedSlip
              ? 'Confirm on the side tray to open, or tap another slip to swap.'
              : 'Tap or drag any folded slip out of the bowl onto the side tray.'
            : effectiveInteract
              ? 'Drag the fishbowl to mix, or switch to Pick (hand) to grab a slip.'
              : 'Watch the papers swirl live inside the bowl.'}
      </p>

      {/* Accessible Fallback Buttons */}
      {effectiveInteract && (
        <div className="w-full flex flex-col sm:flex-row gap-3 mt-2.5">
          <button
            type="button"
            disabled={isConfirmingDraw}
            onClick={handleShakeButton}
            className="pixel-btn flex-1 bg-[#f2c17d] px-4 py-2.5 font-pixel-display text-[10px] sm:text-xs text-[#2b1d14]"
          >
            Shake!
          </button>
          <button
            type="button"
            disabled={!effectiveDraw || isConfirmingDraw}
            onClick={handlePickRandomButton}
            className="pixel-btn pixel-btn-primary flex-1 bg-[#d97736] px-4 py-2.5 font-pixel-display text-[10px] sm:text-xs text-[#fbf4e4]"
          >
            Pick Random Paper
          </button>
        </div>
      )}
    </div>
  );
};
