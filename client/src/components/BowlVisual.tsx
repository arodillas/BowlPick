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

const MAX_OFFSET_X = 52;
const MAX_OFFSET_Y = 26;
const MAX_TILT_DEG = 18;
const SHAKE_THRESHOLD_PX = 140;
const DRAG_EMIT_INTERVAL_MS = 60;
const MIX_COOLDOWN_MS = 520;
const TAP_MAX_DIST_PX = 10;
const PICK_ANIM_DURATION_MS = 300;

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
];

const RESTING_ANGLES = [-22, 16, -8, 28, -32, 6, -16, 24, 0, -26, 18, -12];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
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

  const [isDraggingLocal, setIsDraggingLocal] = useState(false);
  const [localOffset, setLocalOffset] = useState({ dx: 0, dy: 0, tilt: 0 });
  const [hoveredSlipIndex, setHoveredSlipIndex] = useState<number | null>(null);
  const [pickingSlipIndex, setPickingSlipIndex] = useState<number | null>(null);
  const [slipsRender, setSlipsRender] = useState<SlipPhysics[]>(() =>
    createInitialSlips(visibleSlips)
  );

  const slipsRef = useRef<SlipPhysics[]>(slipsRender);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);
  const pickTimerRef = useRef<number | null>(null);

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

  // Cleanup animation frame and pick timer on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (pickTimerRef.current !== null) window.clearTimeout(pickTimerRef.current);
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

  const triggerAnimatedPick = useCallback(
    (slipIdx: number) => {
      if (!canDraw || pickingSlipIndex !== null) return;
      if (prefersReducedMotion()) {
        setHoveredSlipIndex(null);
        onDraw();
        return;
      }
      setPickingSlipIndex(slipIdx);
      setHoveredSlipIndex(null);

      if (pickTimerRef.current !== null) window.clearTimeout(pickTimerRef.current);
      pickTimerRef.current = window.setTimeout(() => {
        setPickingSlipIndex(null);
        pickTimerRef.current = null;
        onDraw();
      }, PICK_ANIM_DURATION_MS);
    },
    [canDraw, pickingSlipIndex, onDraw]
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

      onDragEmit({ dx: 0, dy: 0, tilt: 0, isDragging: false });

      if (
        allowTapDraw &&
        startedOnSlipIndexRef.current !== null &&
        totalMovedRef.current < TAP_MAX_DIST_PX &&
        canDraw
      ) {
        triggerAnimatedPick(startedOnSlipIndexRef.current);
      }

      startedOnSlipIndexRef.current = null;
      totalMovedRef.current = 0;
    },
    [canDraw, onDragEmit, triggerAnimatedPick]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!effectiveInteract || pickingSlipIndex !== null) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    const target = e.target as HTMLElement;
    const slipEl = target.closest<HTMLElement>('[data-slip="true"]');
    const slipIdx = slipEl ? Number(slipEl.dataset.slipIndex) : null;

    pointerActiveRef.current = true;
    pointerIdRef.current = e.pointerId;
    startPosRef.current = { x: e.clientX, y: e.clientY };
    lastPosRef.current = { x: e.clientX, y: e.clientY };
    totalMovedRef.current = 0;
    accumShakeRef.current = 0;
    startedOnSlipIndexRef.current = slipIdx !== null && !Number.isNaN(slipIdx) ? slipIdx : null;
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

  const handleShakeButton = () => {
    impulseSlips((Math.random() > 0.5 ? 1 : -1) * 240, -190, 1.6);
    onTriggerMix();
  };

  const handlePickRandomButton = () => {
    if (!canDraw || visibleSlips === 0) {
      onDraw();
      return;
    }
    const randomIdx = Math.floor(Math.random() * visibleSlips);
    triggerAnimatedPick(randomIdx);
  };

  const activeRemote = !effectiveInteract && remoteDrag?.isDragging ? remoteDrag : null;
  const renderDx = effectiveInteract ? localOffset.dx : (activeRemote?.dx ?? 0);
  const renderDy = effectiveInteract ? localOffset.dy : (activeRemote?.dy ?? 0);
  const renderTilt = effectiveInteract ? localOffset.tilt : (activeRemote?.tilt ?? 0);
  const isActivelyMoving = isDraggingLocal || Boolean(activeRemote) || isPulseShaking;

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
  } else if (activeRemote) {
    statusBadge = `${activeRemote.pickerName} is mixing...`;
  } else if (shakerName && isPulseShaking) {
    statusBadge = `${shakerName} shook the bowl!`;
  } else if (pickingSlipIndex !== null) {
    statusBadge = 'PICKING SLIP...';
  } else if (isDraggingLocal) {
    statusBadge = 'MIXING...';
  } else if (effectiveInteract) {
    statusBadge = 'SHAKE OR TAP A SLIP!';
  } else if (activePickerName) {
    statusBadge = `Waiting for ${activePickerName}...`;
  }

  return (
    <div className="relative flex flex-col items-center justify-center py-2 select-none">
      {/* Top HUD Bar */}
      <div className="w-full flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          {statusBadge && (
            <span
              className={`pixel-badge inline-block px-2.5 py-1 font-pixel-display text-[9px] sm:text-[10px] leading-snug ${
                isDropTargetActive || recentDropLabel || isActivelyMoving || pickingSlipIndex !== null
                  ? 'bg-[#f2c17d] text-[#2b1d14] animate-rustle-flash'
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
            <span className="pixel-badge bg-[#fffdf7] px-2.5 py-1 font-pixel-display text-[9px] sm:text-[10px] text-[#2b1d14]">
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

      {/* Interactive See-Through Pixel Fishbowl Stage */}
      <div
        ref={dropZoneRef}
        style={{ touchAction: isOpenMode ? 'auto' : 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        className={`relative w-full max-w-sm ${isOpenMode ? 'h-56 sm:h-64' : 'h-64 sm:h-72'} flex items-center justify-center overflow-visible transition-colors ${
          isDropTargetActive
            ? 'border-2 border-dashed border-[#d97736] bg-[#f2c17d]/30'
            : ''
        } ${
          effectiveInteract
            ? isDraggingLocal
              ? 'cursor-grabbing'
              : 'cursor-grab'
            : 'cursor-default'
        }`}
        aria-label={
          effectiveInteract
            ? 'Drag the fishbowl to shake and swirl the papers, or tap any paper inside to draw'
            : 'See-through glass mixing fishbowl'
        }
      >
        <div
          style={{
            transform: isPulseShaking && !isDraggingLocal && !activeRemote ? undefined : bowlTransform,
            transition: isDraggingLocal
              ? 'none'
              : activeRemote
                ? 'transform 70ms linear'
                : 'transform 240ms cubic-bezier(0.22, 1.4, 0.36, 1)',
          }}
          className={`relative w-[240px] h-[204px] sm:w-[272px] sm:h-[231px] ${
            isPulseShaking && !isDraggingLocal && !activeRemote ? 'animate-bowl-shake' : ''
          }`}
        >
          {/* LAYER 1: Back Glass Wall */}
          <div className="absolute inset-0 z-10 pointer-events-none">
            <FishbowlBackSvg />
          </div>

          {/* LAYER 2: Swirling Folded Paper Slips Inside the Fishbowl */}
          <div className="absolute inset-0 z-20 flex items-center justify-center pt-5">
            {slipsRender.map((s) => {
              const isPickingThis = pickingSlipIndex === s.id;
              const isHoveredThis = hoveredSlipIndex === s.id && effectiveDraw && pickingSlipIndex === null;
              const tx = Math.round(isPickingThis ? s.x * 0.2 : s.x);
              const ty = Math.round(isPickingThis ? -136 : s.y);
              const snappedRot = isPickingThis ? 0 : Math.round(s.angle / 15) * 15;
              const scale = isPickingThis ? 1.22 : isHoveredThis ? 1.12 : 1;

              return (
                <button
                  key={s.id}
                  type="button"
                  data-slip="true"
                  data-slip-index={s.id}
                  disabled={!effectiveDraw || pickingSlipIndex !== null}
                  tabIndex={effectiveDraw ? 0 : -1}
                  aria-label={effectiveDraw ? `Pick paper slip ${s.id + 1}` : undefined}
                  onMouseEnter={() => {
                    if (effectiveDraw && !isDraggingLocal) setHoveredSlipIndex(s.id);
                  }}
                  onMouseLeave={() => {
                    setHoveredSlipIndex((prev) => (prev === s.id ? null : prev));
                  }}
                  onKeyDown={(e) => {
                    if (effectiveDraw && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      triggerAnimatedPick(s.id);
                    }
                  }}
                  style={{
                    transform: `translate3d(${tx}px, ${ty}px, 0) rotate(${snappedRot}deg) scale(${scale})`,
                    transition: isPickingThis
                      ? `transform ${PICK_ANIM_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${PICK_ANIM_DURATION_MS}ms ease-in`
                      : 'transform 60ms linear',
                    opacity: isPickingThis ? 0.15 : 1,
                    zIndex: isPickingThis ? 50 : isHoveredThis ? 35 : 20 + s.id,
                  }}
                  className={`absolute p-0 border-0 bg-transparent focus:outline-none ${
                    effectiveDraw ? 'cursor-pointer pointer-events-auto' : 'cursor-default pointer-events-none'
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
                {slipCount} {slipCount === 1 ? 'SLIP' : 'SLIPS'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Helper text */}
      <p className="text-[11px] sm:text-xs text-[#5c4030] text-center mt-2 mb-1">
        {isOpenMode
          ? isDropTargetActive
            ? 'Release to drop your slip into the bowl!'
            : 'Slips drop straight in as each player finishes.'
          : effectiveInteract
            ? 'Drag the glass bowl to swirl papers, or tap any paper inside to pick!'
            : 'Watch the papers swirl live inside the bowl.'}
      </p>

      {/* Accessible Fallback Buttons */}
      {effectiveInteract && (
        <div className="w-full flex flex-col sm:flex-row gap-3 mt-2">
          <button
            type="button"
            disabled={pickingSlipIndex !== null}
            onClick={handleShakeButton}
            className="pixel-btn flex-1 bg-[#f2c17d] px-4 py-2.5 font-pixel-display text-[10px] sm:text-xs text-[#2b1d14]"
          >
            Shake!
          </button>
          <button
            type="button"
            disabled={!effectiveDraw || pickingSlipIndex !== null}
            onClick={handlePickRandomButton}
            className="pixel-btn flex-1 bg-[#d97736] px-4 py-2.5 font-pixel-display text-[10px] sm:text-xs text-[#fbf4e4]"
          >
            Pick Random Paper
          </button>
        </div>
      )}
    </div>
  );
};
