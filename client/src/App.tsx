import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Crown,
  Lock,
  LogOut,
  Pencil,
  QrCode,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_TURN_TIMEOUT_SECONDS,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_ROOM_TITLE_LENGTH,
  MAX_SLIP_TEXT_LENGTH,
  TURN_TIMER_OPTIONS,
  type BowlDragPayload,
  type BowlDraggedEvent,
  type BowlShakenEvent,
  type HostPromotedEvent,
  type PublicRoomState,
  type RoomSettings,
  type SessionCredentials,
  type SlipDroppedEvent,
  type SlipLimitMode,
  type TurnTimeoutEvent,
} from '@bowlpick/shared';
import {
  SERVER_URL,
  clearSessionCredentials,
  listSavedSessions,
  loadSavedSessionCredentials,
  loadTabSessionCredentials,
  saveSessionCredentials,
  socket,
} from './lib/socket';
import { playPixelRustle } from './lib/sound';
import { BowlVisual, PixelPaperSlip, type RemoteDragState } from './components/BowlVisual';
import { DrawnSlipCard } from './components/DrawnSlipCard';
import { QrInviteModal } from './components/QrInviteModal';

type Screen = 'landing' | 'create' | 'join' | 'room';
type ConnectionStatus = 'connected' | 'reconnecting' | 'offline';

function getRoomCodeFromUrl(): string {
  const match = window.location.pathname.match(/^\/room\/([A-Za-z0-9]{4,10})\/?$/);
  return match ? match[1].toUpperCase() : '';
}

function formatTimerOption(seconds: number | null): string {
  return seconds === null ? 'No Timer (Off)' : `${seconds}s`;
}

function PixelMiniBowlIcon() {
  return (
    <svg
      viewBox="0 0 20 16"
      shapeRendering="crispEdges"
      className="pixel-art w-9 h-7 sm:w-10 sm:h-8 shrink-0"
      aria-hidden="true"
    >
      {/* Top rim */}
      <rect x="5" y="1" width="10" height="1" fill="#2b1d14" />
      <rect x="4" y="2" width="1" height="2" fill="#2b1d14" />
      <rect x="15" y="2" width="1" height="2" fill="#2b1d14" />
      {/* Glass interior */}
      <rect x="5" y="2" width="10" height="2" fill="rgba(143,185,214,0.65)" />
      <rect x="3" y="4" width="14" height="2" fill="rgba(218,238,248,0.8)" />
      <rect x="2" y="6" width="16" height="5" fill="rgba(212,235,248,0.82)" />
      <rect x="3" y="11" width="14" height="2" fill="rgba(176,210,232,0.88)" />
      {/* Tiny paper slips visible inside */}
      <rect x="5" y="8" width="4" height="3" fill="#fff7e6" />
      <rect x="10" y="7" width="4" height="4" fill="#ffe4d1" />
      <rect x="8" y="9" width="3" height="3" fill="#e2f2df" />
      {/* Glass glare */}
      <rect x="4" y="6" width="1" height="3" fill="#ffffff" />
      <rect x="5" y="5" width="1" height="1" fill="#ffffff" />
      {/* Outline */}
      <rect x="2" y="4" width="1" height="2" fill="#2b1d14" />
      <rect x="17" y="4" width="1" height="2" fill="#2b1d14" />
      <rect x="1" y="6" width="1" height="5" fill="#2b1d14" />
      <rect x="18" y="6" width="1" height="5" fill="#2b1d14" />
      <rect x="2" y="11" width="1" height="2" fill="#2b1d14" />
      <rect x="17" y="11" width="1" height="2" fill="#2b1d14" />
      <rect x="3" y="13" width="2" height="1" fill="#2b1d14" />
      <rect x="15" y="13" width="2" height="1" fill="#2b1d14" />
      <rect x="5" y="14" width="10" height="1" fill="#2b1d14" />
    </svg>
  );
}

export function App() {
  const initialUrlCode = useMemo(() => getRoomCodeFromUrl(), []);
  const [screen, setScreen] = useState<Screen>(initialUrlCode ? 'join' : 'landing');
  const [roomState, setRoomState] = useState<PublicRoomState | null>(null);
  const [credentials, setCredentials] = useState<SessionCredentials | null>(null);
  const [recentSessions, setRecentSessions] = useState<SessionCredentials[]>(() =>
    listSavedSessions()
  );
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [isQrModalOpen, setIsQrModalOpen] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(() =>
    socket.connected ? 'connected' : 'reconnecting'
  );
  const [isWakingServer, setIsWakingServer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const credentialsRef = useRef<SessionCredentials | null>(null);
  const roomCodeRef = useRef<string | null>(null);

  // Create form state
  const [hostName, setHostName] = useState('');
  const [settings, setSettings] = useState<RoomSettings>({
    title: '',
    allowSelfDraw: false,
    slipLimitMode: 'one_each',
    turnTimeoutSeconds: DEFAULT_TURN_TIMEOUT_SECONDS,
  });

  // Join form state
  const [joinCode, setJoinCode] = useState(initialUrlCode);
  const [joinName, setJoinName] = useState('');

  // Slip submission & manual drag-to-bowl state
  const [slipText, setSlipText] = useState('');
  const [slipsSavedFlash, setSlipsSavedFlash] = useState(false);
  const [recentDropLabel, setRecentDropLabel] = useState<string | null>(null);
  const [draggingSlipPos, setDraggingSlipPos] = useState<{ x: number; y: number } | null>(null);
  const [isOverBowlDropZone, setIsOverBowlDropZone] = useState(false);
  const isSubmittingSlipsRef = useRef(false);
  const bowlDropZoneRef = useRef<HTMLDivElement | null>(null);
  const recentDropTimerRef = useRef<number | null>(null);
  const slipDragPointerIdRef = useRef<number | null>(null);

  // Bowl shake & live drag sync state
  const [isPulseShaking, setIsPulseShaking] = useState(false);
  const [shakerName, setShakerName] = useState<string | null>(null);
  const [shakeCount, setShakeCount] = useState(0);
  const [remoteDrag, setRemoteDrag] = useState<RemoteDragState | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const soundEnabledRef = useRef(true);
  const shakeTimerRef = useRef<number | null>(null);

  // Turn countdown
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  useEffect(() => {
    credentialsRef.current = credentials;
  }, [credentials]);

  useEffect(() => {
    roomCodeRef.current = roomState?.code ?? credentials?.roomCode ?? null;
  }, [roomState?.code, credentials?.roomCode]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const refreshRecentSessions = useCallback(() => {
    setRecentSessions(listSavedSessions());
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  // Keep saved session metadata fresh whenever roomState updates
  useEffect(() => {
    if (!roomState || !credentialsRef.current) return;
    if (credentialsRef.current.roomCode !== roomState.code) return;
    const updated: SessionCredentials = {
      ...credentialsRef.current,
      displayName: roomState.me.displayName,
      roomTitle: roomState.settings.title,
      savedAt: Date.now(),
    };
    saveSessionCredentials(updated);
    credentialsRef.current = updated;
  }, [roomState?.code, roomState?.me.displayName, roomState?.settings.title]);

  // Reset drag, shake counter, and leave confirm whenever active turn or room phase changes
  useEffect(() => {
    setRemoteDrag(null);
    setShakeCount(0);
    setIsPulseShaking(false);
    setShakerName(null);
    setConfirmingLeave(false);
  }, [roomState?.activePickerId, roomState?.status]);

  // Clear slip input when a new round resets slips or room changes
  useEffect(() => {
    if (!roomState || (roomState.status === 'OPEN' && roomState.me.mySlips.length === 0)) {
      setSlipText('');
    }
  }, [roomState?.code, roomState?.status, roomState?.me.mySlips.length]);

  // Attempt automatic rejoin when visiting /room/:code with a saved session (tab or persistent localStorage)
  useEffect(() => {
    if (!initialUrlCode) return;
    const savedCreds =
      loadTabSessionCredentials(initialUrlCode) ?? loadSavedSessionCredentials(initialUrlCode);
    if (!savedCreds) return;

    socket.emit(
      'reconnect_room',
      {
        roomCode: savedCreds.roomCode,
        playerToken: savedCreds.playerToken,
        hostToken: savedCreds.hostToken,
      },
      (res) => {
        if (res.ok && res.data) {
          const refreshed: SessionCredentials = {
            ...savedCreds,
            ...(res.data.hostToken ? { hostToken: res.data.hostToken } : {}),
            displayName: res.data.roomState.me.displayName,
            roomTitle: res.data.roomState.settings.title,
            savedAt: Date.now(),
          };
          saveSessionCredentials(refreshed);
          setCredentials(refreshed);
          refreshRecentSessions();
          setRoomState(res.data.roomState);
          setScreen('room');
        } else {
          clearSessionCredentials(initialUrlCode);
          refreshRecentSessions();
          setError(res.error ?? `Saved session for ${initialUrlCode} is no longer active.`);
        }
      }
    );
  }, [initialUrlCode, refreshRecentSessions]);

  // Socket event listeners (single stable registration using refs)
  useEffect(() => {
    const onRoomState = (state: PublicRoomState) => {
      setRoomState(state);
      setScreen('room');
    };

    const onBowlShaken = (ev: BowlShakenEvent) => {
      setShakeCount(ev.shakeCount);
      setIsPulseShaking(true);
      setShakerName(ev.pickerName);
      if (soundEnabledRef.current) {
        playPixelRustle();
      }
      if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = window.setTimeout(() => {
        setIsPulseShaking(false);
        setShakerName(null);
      }, 420);
    };

    const onBowlDragged = (ev: BowlDraggedEvent) => {
      if (!ev.isDragging) {
        setRemoteDrag(null);
        return;
      }
      setRemoteDrag({
        dx: ev.dx,
        dy: ev.dy,
        tilt: ev.tilt,
        isDragging: true,
        pickerName: ev.pickerName,
      });
    };

    const onKicked = (reason: string) => {
      if (roomCodeRef.current) clearSessionCredentials(roomCodeRef.current);
      refreshRecentSessions();
      setCredentials(null);
      setRoomState(null);
      setRemoteDrag(null);
      setConfirmingLeave(false);
      setIsQrModalOpen(false);
      setScreen('landing');
      window.history.replaceState(null, '', '/');
      setError(reason);
    };

    const onRoomClosed = (reason: string) => {
      if (roomCodeRef.current) clearSessionCredentials(roomCodeRef.current);
      refreshRecentSessions();
      setCredentials(null);
      setRoomState(null);
      setRemoteDrag(null);
      setConfirmingLeave(false);
      setIsQrModalOpen(false);
      setScreen('landing');
      window.history.replaceState(null, '', '/');
      showToast(reason);
    };

    const onConnect = () => {
      setConnectionStatus('connected');
      setIsWakingServer(false);
      const creds = credentialsRef.current;
      if (!creds) return;
      socket.emit(
        'reconnect_room',
        {
          roomCode: creds.roomCode,
          playerToken: creds.playerToken,
          hostToken: creds.hostToken,
        },
        (res) => {
          if (res.ok && res.data) {
            if (res.data.hostToken) {
              const updated: SessionCredentials = {
                ...creds,
                hostToken: res.data.hostToken,
                displayName: res.data.roomState.me.displayName,
                roomTitle: res.data.roomState.settings.title,
                savedAt: Date.now(),
              };
              credentialsRef.current = updated;
              saveSessionCredentials(updated);
              setCredentials(updated);
              refreshRecentSessions();
            }
            setRoomState(res.data.roomState);
            setScreen('room');
          }
        }
      );
    };

    const onTurnTimedOut = (ev: TurnTimeoutEvent) => {
      showToast(ev.message);
    };

    const onSlipDropped = (ev: SlipDroppedEvent) => {
      const label =
        ev.addedCount > 1
          ? `${ev.playerName} dropped ${ev.addedCount} slips!`
          : `${ev.playerName} dropped a slip!`;
      setRecentDropLabel(label);
      if (soundEnabledRef.current) {
        playPixelRustle();
      }
      if (recentDropTimerRef.current) window.clearTimeout(recentDropTimerRef.current);
      recentDropTimerRef.current = window.setTimeout(() => {
        setRecentDropLabel(null);
      }, 2400);
    };

    const onHostPromoted = (ev: HostPromotedEvent) => {
      const current = credentialsRef.current;
      if (current && current.roomCode === ev.roomCode) {
        const updated: SessionCredentials = {
          ...current,
          hostToken: ev.hostToken,
          savedAt: Date.now(),
        };
        // Update ref synchronously so immediate host actions use the new token
        credentialsRef.current = updated;
        saveSessionCredentials(updated);
        setCredentials(updated);
        refreshRecentSessions();
      }
      showToast(ev.message);
    };

    const onDisconnect = () => {
      setConnectionStatus('offline');
    };

    const onConnectError = () => {
      setConnectionStatus('reconnecting');
    };

    const onReconnectAttempt = () => {
      setConnectionStatus('reconnecting');
    };

    const onReconnectFailed = () => {
      setConnectionStatus('offline');
    };

    socket.on('room_state', onRoomState);
    socket.on('bowl_shaken', onBowlShaken);
    socket.on('bowl_dragged', onBowlDragged);
    socket.on('slip_dropped', onSlipDropped);
    socket.on('host_promoted', onHostPromoted);
    socket.on('turn_timed_out', onTurnTimedOut);
    socket.on('kicked', onKicked);
    socket.on('room_closed', onRoomClosed);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.io.on('reconnect_attempt', onReconnectAttempt);
    socket.io.on('reconnect_failed', onReconnectFailed);

    return () => {
      socket.off('room_state', onRoomState);
      socket.off('bowl_shaken', onBowlShaken);
      socket.off('bowl_dragged', onBowlDragged);
      socket.off('slip_dropped', onSlipDropped);
      socket.off('host_promoted', onHostPromoted);
      socket.off('turn_timed_out', onTurnTimedOut);
      socket.off('kicked', onKicked);
      socket.off('room_closed', onRoomClosed);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.io.off('reconnect_attempt', onReconnectAttempt);
      socket.io.off('reconnect_failed', onReconnectFailed);
      if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
      if (recentDropTimerRef.current) window.clearTimeout(recentDropTimerRef.current);
    };
  }, [showToast, refreshRecentSessions]);

  // Ping /health on mount to wake up Render cold-starts cleanly
  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | null = null;
    let activeController: AbortController | null = null;

    if (socket.connected) {
      setIsWakingServer(false);
      return;
    }

    const showBannerTimer = window.setTimeout(() => {
      if (!cancelled && !socket.connected) {
        setIsWakingServer(true);
      }
    }, 2000);

    const pingHealth = async () => {
      if (cancelled || socket.connected) return;
      activeController = new AbortController();
      try {
        const res = await fetch(`${SERVER_URL}/health`, {
          method: 'GET',
          signal: activeController.signal,
          cache: 'no-store',
        });
        if (cancelled) return;
        if (res.ok) {
          window.clearTimeout(showBannerTimer);
          setIsWakingServer(false);
          return;
        }
      } catch {
        // Backend may still be waking up on Render free tier
      }
      if (!cancelled && !socket.connected) {
        retryTimer = window.setTimeout(pingHealth, 3000);
      }
    };

    void pingHealth();

    return () => {
      cancelled = true;
      window.clearTimeout(showBannerTimer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      activeController?.abort();
    };
  }, []);

  // Turn countdown timer (completely disabled when turnTimeoutSeconds is null)
  useEffect(() => {
    if (
      !roomState ||
      roomState.status !== 'DRAWING' ||
      roomState.settings.turnTimeoutSeconds === null ||
      !roomState.turnStartedAt
    ) {
      setSecondsLeft(null);
      return;
    }

    const timeoutSeconds = roomState.settings.turnTimeoutSeconds;
    const update = () => {
      const elapsed = Math.floor((Date.now() - roomState.turnStartedAt!) / 1000);
      const remaining = Math.max(0, timeoutSeconds - elapsed);
      setSecondsLeft(remaining);
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [roomState?.status, roomState?.turnStartedAt, roomState?.settings.turnTimeoutSeconds]);

  const handleMixBowl = useCallback(() => {
    if (!roomState || roomState.status !== 'DRAWING') return;
    if (roomState.activePickerId !== roomState.me.playerId) return;
    const creds = credentialsRef.current;
    if (!creds) return;
    socket.emit(
      'mix_bowl',
      { roomCode: creds.roomCode, playerToken: creds.playerToken },
      (res) => {
        if (!res.ok && res.error) {
          showToast(res.error);
        }
      }
    );
  }, [roomState, showToast]);

  const handleBowlDragEmit = useCallback(
    (payload: Omit<BowlDragPayload, 'roomCode' | 'playerToken'>) => {
      if (!roomState || roomState.status !== 'DRAWING') return;
      if (roomState.activePickerId !== roomState.me.playerId) return;
      const creds = credentialsRef.current;
      if (!creds) return;
      socket.emit('bowl_drag', {
        ...payload,
        roomCode: creds.roomCode,
        playerToken: creds.playerToken,
      });
    },
    [roomState]
  );

  const handleDrawSlip = useCallback(() => {
    const creds = credentialsRef.current;
    if (!creds) return;
    socket.emit(
      'draw_slip',
      { roomCode: creds.roomCode, playerToken: creds.playerToken },
      (res) => {
        if (!res.ok && res.error) setError(res.error);
      }
    );
  }, []);

  // Optional DeviceMotionEvent shake-to-mix on mobile
  useEffect(() => {
    if (
      !roomState ||
      roomState.status !== 'DRAWING' ||
      roomState.activePickerId !== roomState.me.playerId ||
      roomState.me.myDrawnSlip !== null
    ) {
      return;
    }

    let lastShake = 0;
    const onMotion = (e: DeviceMotionEvent) => {
      const acc = e.accelerationIncludingGravity;
      if (!acc) return;
      const total = Math.abs(acc.x ?? 0) + Math.abs(acc.y ?? 0) + Math.abs(acc.z ?? 0);
      const now = Date.now();
      if (total > 28 && now - lastShake > 700) {
        lastShake = now;
        handleMixBowl();
      }
    };

    window.addEventListener('devicemotion', onMotion);
    return () => window.removeEventListener('devicemotion', onMotion);
  }, [roomState, handleMixBowl]);

  const handleCreateRoom = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsBusy(true);
    socket.emit('create_room', { hostName, settings }, (res) => {
      setIsBusy(false);
      if (!res.ok || !res.data) {
        setError(res.error ?? 'Failed to create room.');
        return;
      }
      const creds: SessionCredentials = {
        ...res.data.credentials,
        displayName: res.data.roomState.me.displayName,
        roomTitle: res.data.roomState.settings.title,
        savedAt: Date.now(),
      };
      saveSessionCredentials(creds);
      setCredentials(creds);
      refreshRecentSessions();
      window.history.replaceState(null, '', `/room/${creds.roomCode}`);
      setRoomState(res.data.roomState);
      setScreen('room');
    });
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsBusy(true);
    socket.emit('join_room', { roomCode: joinCode, displayName: joinName }, (res) => {
      setIsBusy(false);
      if (!res.ok || !res.data) {
        setError(res.error ?? 'Failed to join room.');
        return;
      }
      const creds: SessionCredentials = {
        ...res.data.credentials,
        displayName: res.data.roomState.me.displayName,
        roomTitle: res.data.roomState.settings.title,
        savedAt: Date.now(),
      };
      saveSessionCredentials(creds);
      setCredentials(creds);
      refreshRecentSessions();
      window.history.replaceState(null, '', `/room/${creds.roomCode}`);
      setRoomState(res.data.roomState);
      setScreen('room');
    });
  };

  const handleRejoinSession = (saved: SessionCredentials) => {
    setError(null);
    setIsBusy(true);
    socket.emit(
      'reconnect_room',
      {
        roomCode: saved.roomCode,
        playerToken: saved.playerToken,
        hostToken: saved.hostToken,
      },
      (res) => {
        setIsBusy(false);
        if (!res.ok || !res.data) {
          clearSessionCredentials(saved.roomCode);
          refreshRecentSessions();
          setError(
            res.error ??
              `Room ${saved.roomCode} is no longer available and was removed from recent bowls.`
          );
          return;
        }
        const refreshed: SessionCredentials = {
          ...saved,
          ...(res.data.hostToken ? { hostToken: res.data.hostToken } : {}),
          displayName: res.data.roomState.me.displayName,
          roomTitle: res.data.roomState.settings.title,
          savedAt: Date.now(),
        };
        saveSessionCredentials(refreshed);
        setCredentials(refreshed);
        refreshRecentSessions();
        window.history.replaceState(null, '', `/room/${saved.roomCode}`);
        setRoomState(res.data.roomState);
        setScreen('room');
      }
    );
  };

  const handleForgetSession = (roomCode: string) => {
    clearSessionCredentials(roomCode);
    refreshRecentSessions();
  };

  const handleLeaveRoom = () => {
    if (!roomState || !credentials) return;
    const wasHost = roomState.me.isHost;
    const hadOthers =
      roomState.participants.filter((p) => p.id !== roomState.me.playerId && !p.hasLeft).length > 0;
    setError(null);
    setIsBusy(true);
    socket.emit(
      'leave_room',
      {
        roomCode: roomState.code,
        playerToken: credentials.playerToken,
      },
      (res) => {
        setIsBusy(false);
        if (!res.ok) {
          setError(res.error ?? 'Could not leave the room.');
          setConfirmingLeave(false);
          return;
        }
        clearSessionCredentials(roomState.code);
        refreshRecentSessions();
        setCredentials(null);
        setRoomState(null);
        setSlipText('');
        setRemoteDrag(null);
        setConfirmingLeave(false);
        setIsQrModalOpen(false);
        setScreen('landing');
        window.history.replaceState(null, '', '/');
        showToast(
          wasHost
            ? hadOthers
              ? 'Host transferred. You left the bowl.'
              : 'Room closed.'
            : 'You left the bowl.'
        );
      }
    );
  };

  const handleCloseRoom = () => {
    if (!roomState || !credentials?.hostToken) return;
    setError(null);
    setIsBusy(true);
    socket.emit(
      'close_room',
      {
        roomCode: roomState.code,
        hostToken: credentials.hostToken,
      },
      (res) => {
        setIsBusy(false);
        if (!res.ok) {
          setError(res.error ?? 'Could not close the room.');
          setConfirmingLeave(false);
          return;
        }
        clearSessionCredentials(roomState.code);
        refreshRecentSessions();
        setCredentials(null);
        setRoomState(null);
        setSlipText('');
        setRemoteDrag(null);
        setConfirmingLeave(false);
        setIsQrModalOpen(false);
        setScreen('landing');
        window.history.replaceState(null, '', '/');
        showToast('Room closed for everyone.');
      }
    );
  };

  const handleUpdateTurnTimer = (rawValue: string) => {
    if (!roomState || !credentials?.hostToken) return;
    const nextTimer = rawValue === 'none' ? null : Number(rawValue);
    socket.emit(
      'update_turn_timer',
      {
        roomCode: roomState.code,
        hostToken: credentials.hostToken,
        turnTimeoutSeconds: nextTimer,
      },
      (res) => {
        if (!res.ok) {
          setError(res.error ?? 'Could not update turn timer.');
          return;
        }
        showToast(nextTimer === null ? 'Turn timer turned OFF' : `Turn timer set to ${nextTimer}s`);
      }
    );
  };

  const isOneEachLocked = Boolean(
    roomState &&
      roomState.settings.slipLimitMode === 'one_each' &&
      roomState.me.mySlips.length >= 1
  );

  const canDropSlipNow = Boolean(
    roomState &&
      roomState.status === 'OPEN' &&
      !isOneEachLocked &&
      slipText.trim().length > 0 &&
      !isBusy
  );

  const submitSlipsNow = useCallback(() => {
    if (!roomState || !credentials || isSubmittingSlipsRef.current) return;
    if (roomState.status !== 'OPEN') return;

    if (roomState.settings.slipLimitMode === 'one_each' && roomState.me.mySlips.length >= 1) {
      showToast('Already in the bowl!');
      return;
    }

    const trimmed = slipText.trim();
    if (!trimmed) {
      setError('Please write your paper slip before dropping it into the bowl.');
      return;
    }

    const isUnlimited = roomState.settings.slipLimitMode === 'unlimited';
    setError(null);
    isSubmittingSlipsRef.current = true;
    setIsBusy(true);
    socket.emit(
      'submit_slips',
      {
        roomCode: roomState.code,
        playerToken: credentials.playerToken,
        slips: [trimmed],
      },
      (res) => {
        isSubmittingSlipsRef.current = false;
        setIsBusy(false);
        if (!res.ok) {
          setError(res.error ?? 'Could not save slip.');
          return;
        }
        setSlipText('');
        setSlipsSavedFlash(true);
        showToast(isUnlimited ? 'Slip dropped! Write another anytime.' : 'Slip dropped in bowl!');
        window.setTimeout(() => setSlipsSavedFlash(false), 1800);
      }
    );
  }, [roomState, credentials, slipText, showToast]);

  const handleSubmitSlips = (e: React.FormEvent) => {
    e.preventDefault();
    submitSlipsNow();
  };

  const isPointOverBowl = useCallback((clientX: number, clientY: number): boolean => {
    const el = bowlDropZoneRef.current;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const pad = 20;
    return (
      clientX >= rect.left - pad &&
      clientX <= rect.right + pad &&
      clientY >= rect.top - pad &&
      clientY <= rect.bottom + pad
    );
  }, []);

  const handleSlipDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canDropSlipNow || isSubmittingSlipsRef.current) {
      return;
    }
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    slipDragPointerIdRef.current = e.pointerId;
    setDraggingSlipPos({ x: e.clientX, y: e.clientY });
    setIsOverBowlDropZone(isPointOverBowl(e.clientX, e.clientY));
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Safe fallback if pointer capture is unsupported
    }
  };

  const handleSlipDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (slipDragPointerIdRef.current !== e.pointerId) return;
    setDraggingSlipPos({ x: e.clientX, y: e.clientY });
    setIsOverBowlDropZone(isPointOverBowl(e.clientX, e.clientY));
  };

  const handleSlipDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (slipDragPointerIdRef.current !== e.pointerId) return;
    const droppedInside = isPointOverBowl(e.clientX, e.clientY);
    slipDragPointerIdRef.current = null;
    setDraggingSlipPos(null);
    setIsOverBowlDropZone(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if already released
    }
    if (droppedInside) {
      submitSlipsNow();
    }
  };

  const handleSlipDragCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (slipDragPointerIdRef.current !== e.pointerId) return;
    slipDragPointerIdRef.current = null;
    setDraggingSlipPos(null);
    setIsOverBowlDropZone(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if already released
    }
  };

  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text).then(() => {
      showToast(`${label} copied!`);
    });
  };

  const activePicker = useMemo(() => {
    if (!roomState || !roomState.activePickerId) return null;
    return roomState.participants.find((p) => p.id === roomState.activePickerId) ?? null;
  }, [roomState]);

  const isMyTurn = Boolean(
    roomState &&
      roomState.status === 'DRAWING' &&
      roomState.activePickerId === roomState.me.playerId
  );

  return (
    <div className="min-h-screen w-full flex flex-col items-center px-3 sm:px-5 py-5 sm:py-8 overflow-x-hidden">
      {/* Floating pixel slip while dragging to drop into the bowl */}
      {draggingSlipPos && (
        <div
          style={{
            left: draggingSlipPos.x,
            top: draggingSlipPos.y,
            transform: 'translate(-50%, -50%) rotate(-8deg) scale(1.1)',
          }}
          className="fixed z-50 pointer-events-none"
          aria-hidden="true"
        >
          <PixelPaperSlip paletteIndex={0} isHovered={isOverBowlDropZone} />
        </div>
      )}

      {/* Pixel Toast */}
      {toast && (
        <div className="fixed top-4 z-50 pixel-badge bg-[#2b1d14] px-4 py-2 font-pixel-display text-[10px] text-[#fbf4e4]">
          {toast}
        </div>
      )}

      {/* Header */}
      <header
        className={`w-full ${
          screen === 'room' ? 'max-w-5xl' : 'max-w-2xl'
        } flex items-center justify-between gap-2 mb-5`}
      >
        <button
          type="button"
          onClick={() => {
            if (!roomState) {
              setScreen('landing');
              refreshRecentSessions();
            }
          }}
          className="flex items-center gap-2.5 text-left cursor-pointer"
        >
          <PixelMiniBowlIcon />
          <div>
            <h1 className="font-pixel-display text-sm sm:text-base text-[#2b1d14] tracking-tight leading-none">
              BowlPick
            </h1>
            <p className="font-pixel-body text-[10px] text-[#7a5c46] mt-1">
              Cozy pixel paper draw
            </p>
          </div>
        </button>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span
            className="border-2 border-[#2b1d14]/30 inline-flex items-center gap-1.5 bg-[#fffdf7]/85 px-2 py-1 font-pixel-body text-[10px] font-bold text-[#5c4030]"
            aria-live="polite"
          >
            <span
              className={`w-2.5 h-2.5 border border-[#2b1d14]/60 ${
                connectionStatus === 'connected'
                  ? 'bg-[#4e8a5b]'
                  : connectionStatus === 'reconnecting'
                    ? 'bg-[#d97736]'
                    : 'bg-[#c44536]'
              }`}
              aria-hidden="true"
            />
            {connectionStatus === 'connected'
              ? 'Connected'
              : connectionStatus === 'reconnecting'
                ? 'Reconnecting...'
                : 'Offline'}
          </span>

          {roomState && (
            <span className="pixel-badge bg-[#f2c17d] px-2.5 py-1 font-pixel-display text-[10px] text-[#2b1d14] tracking-widest">
              {roomState.code}
            </span>
          )}
        </div>
      </header>

      {/* Cold-start Render Waking Banner */}
      {isWakingServer && (
        <div
          className={`w-full ${
            screen === 'room' ? 'max-w-5xl' : 'max-w-2xl'
          } mb-4 pixel-surface-soft bg-[#f2c17d]/60 px-4 py-3 flex items-center gap-3`}
          role="status"
          aria-live="polite"
        >
          <div className="animate-bowl-bob shrink-0">
            <PixelMiniBowlIcon />
          </div>
          <div className="min-w-0">
            <p className="font-pixel-display text-[9px] sm:text-[10px] text-[#2b1d14] leading-snug">
              Waking up the bowl server<span className="pixel-dots" />
            </p>
            <p className="font-pixel-body text-[10px] sm:text-[11px] text-[#6e523d] mt-0.5">
              First request after idle can take ~30–50s on Render&apos;s free tier.
            </p>
          </div>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div
          className={`w-full ${
            screen === 'room' ? 'max-w-5xl' : 'max-w-2xl'
          } mb-4 pixel-badge bg-[#f8dbd6] border-[#993226] px-4 py-3 text-xs sm:text-sm text-[#7a2319] flex items-center justify-between gap-3`}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="pixel-btn-sm min-h-[32px] px-2 bg-[#c44536] text-[#fbf4e4] font-pixel-display text-[10px]"
          >
            X
          </button>
        </div>
      )}

      {/* LANDING */}
      {screen === 'landing' && (
        <main className="w-full max-w-md space-y-5">
          <section className="pixel-card p-5 sm:p-7">
            <div className="text-center mb-6">
              <div className="inline-flex items-center justify-center pixel-panel bg-[#f3e3c3] px-5 py-4 mb-4">
                <PixelMiniBowlIcon />
              </div>
              <h2 className="font-pixel-display text-sm sm:text-base leading-relaxed text-[#2b1d14]">
                Secret Bowl Draws
              </h2>
              <p className="mt-3 font-pixel-body text-xs sm:text-sm text-[#5c4030] leading-relaxed">
                Drop pixel paper slips into the glass bowl, swirl to mix, and tap a paper to draw
                privately!
              </p>
            </div>

            <div className="space-y-3">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setScreen('create');
                }}
                className="pixel-btn pixel-btn-primary w-full bg-[#d97736] px-4 py-3 font-pixel-display text-[10px] sm:text-xs text-[#fbf4e4]"
              >
                Create a Bowl (Host)
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setScreen('join');
                }}
                className="pixel-btn w-full bg-[#f3e3c3] px-4 py-3 font-pixel-display text-[10px] sm:text-xs text-[#2b1d14]"
              >
                Join with Code
              </button>
            </div>
          </section>

          {/* Rejoin Recent Bowl Card */}
          {recentSessions.length > 0 && (
            <section className="pixel-surface-soft p-4 sm:p-5">
              <h3 className="font-pixel-body text-[11px] font-bold uppercase tracking-wider text-[#5c4030] flex items-center gap-2 mb-3">
                <RotateCcw className="w-3.5 h-3.5" />
                Rejoin Recent Bowl
              </h3>
              <ul className="space-y-2">
                {recentSessions.map((saved) => (
                  <li
                    key={saved.roomCode}
                    className="border border-[#2b1d14]/25 bg-[#fffdf7]/90 px-3 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-pixel-display text-[10px] text-[#355a7c]">
                          {saved.roomCode}
                        </span>
                        {saved.hostToken && (
                          <span className="bg-[#f2c17d] border border-[#2b1d14] px-1 text-[8px] font-pixel-display text-[#2b1d14]">
                            HOST
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-bold text-[#2b1d14] truncate mt-0.5">
                        {saved.displayName ?? 'Saved Player'}
                        {saved.roomTitle ? ` • ${saved.roomTitle}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRejoinSession(saved)}
                        className="pixel-btn-sm min-h-[38px] bg-[#4e8a5b] px-2.5 font-pixel-display text-[9px] text-[#fbf4e4]"
                      >
                        Rejoin
                      </button>
                      <button
                        type="button"
                        onClick={() => handleForgetSession(saved.roomCode)}
                        className="pixel-btn-sm min-h-[38px] bg-[#f3e3c3] px-2 font-pixel-display text-[9px] text-[#5c4030]"
                        title={`Forget ${saved.roomCode}`}
                      >
                        X
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </main>
      )}

      {/* CREATE BOWL */}
      {screen === 'create' && (
        <main className="w-full max-w-md pixel-card p-5 sm:p-7">
          <h2 className="font-pixel-display text-xs sm:text-sm text-[#2b1d14] mb-5">
            Host a New Bowl
          </h2>
          <form onSubmit={handleCreateRoom} className="space-y-4">
            <div>
              <label className="block font-pixel-display text-[9px] text-[#5c4030] mb-1.5">
                YOUR DISPLAY NAME
              </label>
              <input
                type="text"
                required
                maxLength={MAX_DISPLAY_NAME_LENGTH}
                value={hostName}
                onChange={(e) => setHostName(e.target.value)}
                placeholder="e.g. Juan"
                className="pixel-input w-full px-3 py-2.5 text-sm min-h-[44px]"
              />
            </div>

            <div>
              <label className="block font-pixel-display text-[9px] text-[#5c4030] mb-1.5">
                ROOM TITLE
              </label>
              <input
                type="text"
                required
                maxLength={MAX_ROOM_TITLE_LENGTH}
                value={settings.title}
                onChange={(e) => setSettings({ ...settings, title: e.target.value })}
                placeholder="e.g. Barkada Exchange 2026"
                className="pixel-input w-full px-3 py-2.5 text-sm min-h-[44px]"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-pixel-display text-[9px] text-[#5c4030] mb-1.5">
                  SLIPS / PLAYER
                </label>
                <select
                  value={settings.slipLimitMode}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      slipLimitMode: e.target.value as SlipLimitMode,
                    })
                  }
                  className="pixel-input w-full px-2.5 py-2.5 text-xs sm:text-sm min-h-[44px]"
                >
                  <option value="one_each">One each (1 slip)</option>
                  <option value="unlimited">Multiple (Unlimited)</option>
                </select>
              </div>

              <div>
                <label className="block font-pixel-display text-[9px] text-[#5c4030] mb-1.5">
                  TURN TIMER
                </label>
                <select
                  value={settings.turnTimeoutSeconds === null ? 'none' : String(settings.turnTimeoutSeconds)}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      turnTimeoutSeconds: e.target.value === 'none' ? null : Number(e.target.value),
                    })
                  }
                  className="pixel-input w-full px-2.5 py-2.5 text-xs sm:text-sm min-h-[44px]"
                >
                  {TURN_TIMER_OPTIONS.map((opt) => (
                    <option key={opt === null ? 'none' : opt} value={opt === null ? 'none' : String(opt)}>
                      {formatTimerOption(opt)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="pixel-panel flex items-center justify-between gap-3 px-3.5 py-3 cursor-pointer">
              <div>
                <span className="block text-xs font-bold text-[#2b1d14]">
                  Allow Drawing Own Paper
                </span>
                <p className="text-[11px] text-[#5c4030]">Keep OFF for Secret Santa swaps</p>
              </div>
              <input
                type="checkbox"
                checked={settings.allowSelfDraw}
                onChange={(e) => setSettings({ ...settings, allowSelfDraw: e.target.checked })}
                className="pixel-checkbox"
              />
            </label>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setScreen('landing')}
                className="pixel-btn flex-1 bg-[#f3e3c3] px-3 font-pixel-display text-[10px] text-[#2b1d14]"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={isBusy}
                className="pixel-btn pixel-btn-primary flex-1 bg-[#d97736] px-3 font-pixel-display text-[10px] text-[#fbf4e4]"
              >
                {isBusy ? 'Saving...' : 'Create'}
              </button>
            </div>
          </form>
        </main>
      )}

      {/* JOIN BOWL */}
      {screen === 'join' && (
        <main className="w-full max-w-md pixel-card p-5 sm:p-7">
          <h2 className="font-pixel-display text-xs sm:text-sm text-[#2b1d14] mb-5">
            Join a Bowl
          </h2>
          <form onSubmit={handleJoinRoom} className="space-y-4">
            <div>
              <label className="block font-pixel-display text-[9px] text-[#5c4030] mb-1.5">
                ROOM CODE
              </label>
              <input
                type="text"
                required
                maxLength={6}
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="ABCD23"
                className="pixel-input w-full px-3 py-2.5 text-center font-pixel-display text-base tracking-widest uppercase min-h-[48px]"
              />
            </div>

            <div>
              <label className="block font-pixel-display text-[9px] text-[#5c4030] mb-1.5">
                YOUR DISPLAY NAME
              </label>
              <input
                type="text"
                required
                maxLength={MAX_DISPLAY_NAME_LENGTH}
                value={joinName}
                onChange={(e) => setJoinName(e.target.value)}
                placeholder="e.g. Maria"
                className="pixel-input w-full px-3 py-2.5 text-sm min-h-[44px]"
              />
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setScreen('landing');
                  refreshRecentSessions();
                }}
                className="pixel-btn flex-1 bg-[#f3e3c3] px-3 font-pixel-display text-[10px] text-[#2b1d14]"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={isBusy}
                className="pixel-btn flex-1 bg-[#4f7da6] px-3 font-pixel-display text-[10px] text-[#fbf4e4]"
              >
                {isBusy ? 'Joining...' : 'Join'}
              </button>
            </div>
          </form>
        </main>
      )}

      {/* ROOM */}
      {screen === 'room' && roomState && (
        <main className="w-full max-w-5xl space-y-5">
          {/* Room Metadata Bar (softened secondary strip) */}
          <section className="pixel-strip p-3.5 sm:p-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-pixel-display text-xs sm:text-sm text-[#2b1d14] leading-snug break-words">
                    {roomState.settings.title}
                  </h2>
                  <span
                    className={`border border-[#2b1d14]/60 px-2 py-0.5 font-pixel-display text-[8px] ${
                      roomState.status === 'OPEN'
                        ? 'bg-[#4e8a5b] text-[#fbf4e4]'
                        : roomState.status === 'DRAWING'
                          ? 'bg-[#d97736] text-[#fbf4e4]'
                          : 'bg-[#5c4030] text-[#fbf4e4]'
                    }`}
                  >
                    {roomState.status}
                  </span>
                </div>
                <p className="text-[11px] text-[#7a5c46] mt-1.5 leading-relaxed">
                  You: <strong className="text-[#4a3324]">{roomState.me.displayName}</strong>
                  {roomState.me.isHost && ' (Host)'} ·{' '}
                  {roomState.settings.slipLimitMode === 'one_each'
                    ? 'One slip each'
                    : 'Unlimited slips'}{' '}
                  · {roomState.settings.allowSelfDraw ? 'Self-draw ON' : 'Self-draw OFF'} ·{' '}
                  {roomState.settings.turnTimeoutSeconds === null
                    ? 'No timer'
                    : `${roomState.settings.turnTimeoutSeconds}s timer`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy(roomState.code, 'Room code')}
                  className="pixel-btn-sm min-h-[38px] bg-[#f2c17d] px-2.5 font-pixel-display text-[9px] text-[#2b1d14]"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {roomState.code}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(`${window.location.origin}/room/${roomState.code}`, 'Invite link')
                  }
                  className="pixel-btn-sm min-h-[38px] bg-[#fffdf7] px-2.5 font-pixel-body text-[11px] font-bold text-[#2b1d14]"
                >
                  Copy Link
                </button>
                <button
                  type="button"
                  onClick={() => setIsQrModalOpen(true)}
                  className="pixel-btn-sm min-h-[38px] bg-[#fffdf7] px-2.5 font-pixel-body text-[11px] font-bold text-[#2b1d14]"
                  aria-label="Open QR code invite modal"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  QR
                </button>

                {!confirmingLeave && (
                  <button
                    type="button"
                    onClick={() => setConfirmingLeave(true)}
                    className="pixel-btn-sm min-h-[38px] bg-[#f8dbd6] px-2.5 font-pixel-body text-[11px] font-bold text-[#993226]"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Leave
                  </button>
                )}
              </div>
            </div>

            {/* Leave Room confirmation strip for both host and non-host */}
            {confirmingLeave && (() => {
              const otherActivePlayers = roomState.participants.filter(
                (p) => p.id !== roomState.me.playerId && !p.hasLeft
              ).length;
              return (
                <div className="mt-3 pixel-panel bg-[#f8dbd6] border-[#993226] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#7a2319]">
                    {roomState.me.isHost
                      ? otherActivePlayers > 0
                        ? 'Transfer host to another player and leave, or end the room for everyone?'
                        : "You're the only one left. Leaving will close this room."
                      : roomState.status === 'OPEN'
                        ? 'Leave this lobby and remove your slip(s)?'
                        : 'Leave this bowl? You will not be able to rejoin this session.'}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmingLeave(false)}
                      className="pixel-btn-sm min-h-[36px] bg-[#fbf4e4] px-3 text-xs font-bold text-[#2b1d14]"
                    >
                      Cancel
                    </button>
                    {roomState.me.isHost && otherActivePlayers > 0 && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={handleCloseRoom}
                        className="pixel-btn-sm min-h-[36px] bg-[#5c4030] px-3 font-pixel-display text-[9px] text-[#fbf4e4]"
                      >
                        End Room
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={handleLeaveRoom}
                      className="pixel-btn-sm min-h-[36px] bg-[#c44536] px-3 font-pixel-display text-[9px] text-[#fbf4e4]"
                    >
                      {roomState.me.isHost
                        ? otherActivePlayers > 0
                          ? 'Transfer Host & Leave'
                          : 'Leave & Close'
                        : 'Confirm Leave'}
                    </button>
                  </div>
                </div>
              );
            })()}
          </section>

          <QrInviteModal
            isOpen={isQrModalOpen}
            roomCode={roomState.code}
            inviteUrl={`${window.location.origin}/room/${roomState.code}`}
            onCopyLink={() =>
              handleCopy(`${window.location.origin}/room/${roomState.code}`, 'Invite link')
            }
            onClose={() => setIsQrModalOpen(false)}
          />

          {/* Responsive Two-Column Desktop Layout: Dominant Stage + Compact Sidebar */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
            {/* LEFT PRIMARY STAGE */}
            <div className="lg:col-span-8 space-y-5">
              {/* OPEN STATE: Live Fishbowl + Drop Slips */}
              {roomState.status === 'OPEN' && (
                <section className="pixel-card p-5 sm:p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-pixel-display text-[10px] sm:text-xs text-[#2b1d14]">
                      {roomState.settings.slipLimitMode === 'unlimited'
                        ? 'Drop Paper Slips'
                        : 'Drop Your Paper Slip'}
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {roomState.settings.slipLimitMode === 'unlimited' && (
                        <span className="border border-[#386843]/50 bg-[#e2f2df] px-2 py-0.5 font-pixel-body text-[10px] font-bold text-[#2b5234]">
                          You dropped: {roomState.me.mySlips.length}
                        </span>
                      )}
                      <span className="border border-[#2b1d14]/25 bg-[#f3e3c3] px-2 py-0.5 font-pixel-body text-[10px] font-bold text-[#5c4030]">
                        {roomState.totalSlipsInBowl} in bowl
                      </span>
                    </div>
                  </div>

                  {/* Live Fishbowl visible during OPEN so dropped slips animate straight in */}
                  <BowlVisual
                    mode="open"
                    slipCount={roomState.totalSlipsInBowl}
                    canInteract={false}
                    canDraw={false}
                    activePickerName={null}
                    shakeCount={0}
                    isPulseShaking={false}
                    shakerName={null}
                    remoteDrag={null}
                    soundEnabled={soundEnabled}
                    isDropTargetActive={isOverBowlDropZone}
                    recentDropLabel={recentDropLabel}
                    dropZoneRef={bowlDropZoneRef}
                    onToggleSound={() => setSoundEnabled((prev) => !prev)}
                    onDragEmit={handleBowlDragEmit}
                    onTriggerMix={handleMixBowl}
                    onDraw={handleDrawSlip}
                  />

                  {isOneEachLocked ? (
                    <div className="border-2 border-[#386843]/60 bg-[#e2f2df] px-4 py-3 flex items-center justify-center gap-2 text-xs sm:text-sm font-bold text-[#2b5234]">
                      <Check className="w-4 h-4 shrink-0" />
                      <span>Slip dropped! You&apos;re ready — waiting for host to lock the bowl.</span>
                    </div>
                  ) : (
                    <form onSubmit={handleSubmitSlips} className="space-y-3">
                      <div className={slipsSavedFlash ? 'animate-slip-drop' : ''}>
                        <textarea
                          rows={2}
                          required
                          maxLength={MAX_SLIP_TEXT_LENGTH}
                          value={slipText}
                          onChange={(e) => setSlipText(e.target.value)}
                          onKeyDown={(e) => {
                            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                              e.preventDefault();
                              submitSlipsNow();
                            }
                          }}
                          placeholder={
                            roomState.settings.slipLimitMode === 'unlimited' &&
                            roomState.me.mySlips.length > 0
                              ? `Write another secret slip (max ${MAX_SLIP_TEXT_LENGTH} chars — Ctrl+Enter to drop)...`
                              : `Write your secret slip (max ${MAX_SLIP_TEXT_LENGTH} chars — Ctrl+Enter to drop)...`
                          }
                          className="pixel-input w-full px-3 py-2.5 font-pixel-slip text-xl leading-snug"
                        />
                      </div>

                      {/* Tactile drag-to-bowl handle */}
                      {canDropSlipNow && (
                        <div
                          style={{ touchAction: 'none' }}
                          onPointerDown={handleSlipDragStart}
                          onPointerMove={handleSlipDragMove}
                          onPointerUp={handleSlipDragEnd}
                          onPointerCancel={handleSlipDragCancel}
                          className="border-2 border-dashed border-[#8a6a4d]/70 bg-[#fffdf7] px-3 py-2 flex items-center justify-center gap-3 cursor-grab active:cursor-grabbing select-none"
                          title="Drag this folded paper straight up into the fishbowl!"
                        >
                          <div className="scale-75 -my-2">
                            <PixelPaperSlip paletteIndex={0} isHovered={isOverBowlDropZone} />
                          </div>
                          <span className="font-pixel-body text-[11px] font-bold text-[#6e523d]">
                            Drag slip into bowl above
                          </span>
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={!canDropSlipNow}
                        className="pixel-btn pixel-btn-primary w-full bg-[#d97736] px-4 py-3 font-pixel-display text-[10px] sm:text-xs text-[#fbf4e4]"
                      >
                        {roomState.settings.slipLimitMode === 'unlimited' &&
                        roomState.me.mySlips.length > 0
                          ? 'Drop Another Slip'
                          : 'Drop Into Bowl'}
                      </button>
                    </form>
                  )}
                </section>
              )}

              {/* DRAWING STATE */}
              {roomState.status === 'DRAWING' && (
                <section className="pixel-card p-5 sm:p-6 space-y-4">
                  {/* Recessed Turn Banner */}
                  <div className="pixel-strip flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                    <div className="min-w-0">
                      {isMyTurn ? (
                        <p className="font-pixel-display text-[10px] sm:text-xs text-[#b35920] flex items-center gap-1.5 leading-snug">
                          <Sparkles className="w-4 h-4 shrink-0" />
                          YOUR TURN!
                        </p>
                      ) : (
                        <p className="text-xs sm:text-sm font-bold text-[#2b1d14]">
                          Waiting for{' '}
                          <span className="text-[#355a7c]">{activePicker?.displayName}</span> to pick...
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {roomState.settings.turnTimeoutSeconds === null ? (
                        <span className="border border-[#2b1d14]/25 px-2 py-0.5 font-pixel-display text-[8px] bg-[#fffdf7]/80 text-[#7a5c46]">
                          NO LIMIT
                        </span>
                      ) : (
                        secondsLeft !== null && (
                          <span
                            className={`pixel-badge px-2.5 py-1 font-pixel-display text-[10px] ${
                              secondsLeft <= 10
                                ? 'bg-[#c44536] text-[#fbf4e4]'
                                : 'bg-[#fffdf7] text-[#2b1d14]'
                            }`}
                          >
                            {secondsLeft}s
                          </span>
                        )
                      )}
                      {roomState.me.isHost && (
                        <button
                          type="button"
                          onClick={() => {
                            socket.emit(
                              'skip_turn',
                              {
                                roomCode: roomState.code,
                                hostToken: credentials?.hostToken ?? '',
                              },
                              (res) => {
                                if (!res.ok && res.error) setError(res.error);
                              }
                            );
                          }}
                          className="pixel-btn-sm min-h-[36px] bg-[#fbf4e4] px-2.5 text-xs font-bold text-[#2b1d14]"
                          title="Skip AFK player"
                        >
                          <SkipForward className="w-3.5 h-3.5" />
                          Skip
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Transparent Pixel Fishbowl + Shake/Pick Toggle + Side Confirmation Tray */}
                  <BowlVisual
                    slipCount={roomState.remainingSlipsInBowl}
                    canInteract={isMyTurn && roomState.me.myDrawnSlip === null}
                    canDraw={isMyTurn && roomState.me.myDrawnSlip === null}
                    activePickerName={activePicker?.displayName ?? null}
                    shakeCount={shakeCount}
                    isPulseShaking={isPulseShaking}
                    shakerName={shakerName}
                    remoteDrag={remoteDrag}
                    soundEnabled={soundEnabled}
                    onToggleSound={() => setSoundEnabled((prev) => !prev)}
                    onDragEmit={handleBowlDragEmit}
                    onTriggerMix={handleMixBowl}
                    onDraw={handleDrawSlip}
                  />

                  {/* Drawn Slip Reveal */}
                  {roomState.me.myDrawnSlip && (
                    <DrawnSlipCard
                      text={roomState.me.myDrawnSlip.text}
                      showConfirmButton={isMyTurn}
                      onConfirmDone={() => {
                        socket.emit(
                          'pass_bowl',
                          {
                            roomCode: roomState.code,
                            playerToken: credentials?.playerToken ?? '',
                          },
                          (res) => {
                            if (!res.ok && res.error) setError(res.error);
                          }
                        );
                      }}
                    />
                  )}
                </section>
              )}

              {/* COMPLETED STATE */}
              {roomState.status === 'COMPLETED' && (
                <section className="pixel-card p-6 sm:p-8 space-y-5">
                  <div className="text-center">
                    <span className="pixel-badge inline-block bg-[#4e8a5b] px-3 py-1 font-pixel-display text-[10px] text-[#fbf4e4] mb-3">
                      ROUND COMPLETE
                    </span>
                    <h3 className="font-pixel-display text-sm sm:text-base text-[#2b1d14]">
                      All Papers Drawn!
                    </h3>
                    <p className="text-xs sm:text-sm text-[#6e523d] mt-2">
                      Everyone has picked their secret slip.
                    </p>
                  </div>

                  {roomState.me.myDrawnSlip && (
                    <DrawnSlipCard text={roomState.me.myDrawnSlip.text} />
                  )}

                  {roomState.me.isHost && (
                    <div className="flex flex-col sm:flex-row gap-3 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          socket.emit(
                            'start_new_round',
                            {
                              roomCode: roomState.code,
                              hostToken: credentials?.hostToken ?? '',
                            },
                            (res) => {
                              if (!res.ok && res.error) setError(res.error);
                            }
                          );
                        }}
                        className="pixel-btn pixel-btn-primary flex-1 bg-[#d97736] px-4 py-3 font-pixel-display text-[10px] text-[#fbf4e4]"
                      >
                        <RefreshCw className="w-4 h-4" />
                        New Round
                      </button>
                      <button
                        type="button"
                        onClick={handleCloseRoom}
                        className="pixel-btn bg-[#c44536] px-4 py-3 font-pixel-display text-[10px] text-[#fbf4e4]"
                      >
                        <XCircle className="w-4 h-4" />
                        Close Room
                      </button>
                    </div>
                  )}
                </section>
              )}
            </div>

            {/* RIGHT COMPACT SIDEBAR: Host Controls + Players */}
            <aside className="lg:col-span-4 space-y-4">
              {roomState.status === 'OPEN' && roomState.me.isHost && (
                <section className="pixel-surface-soft bg-[#f2c17d]/50 p-4 space-y-3">
                  <div>
                    <h3 className="font-pixel-body text-[11px] font-bold uppercase tracking-wider text-[#2b1d14]">
                      Host Controls
                    </h3>
                    <p className="text-[11px] text-[#6e523d] mt-1 leading-relaxed">
                      {roomState.canStartDrawing
                        ? 'Everyone is ready! Lock the bowl to start drawing.'
                        : roomState.startBlockedReason}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={!roomState.canStartDrawing || isBusy}
                    onClick={() => {
                      setError(null);
                      socket.emit(
                        'lock_bowl',
                        {
                          roomCode: roomState.code,
                          hostToken: credentials?.hostToken ?? '',
                        },
                        (res) => {
                          if (!res.ok && res.error) setError(res.error);
                        }
                      );
                    }}
                    className="pixel-btn pixel-btn-primary w-full bg-[#4f7da6] px-4 py-2.5 font-pixel-display text-[10px] text-[#fbf4e4]"
                  >
                    <Lock className="w-4 h-4" />
                    Lock &amp; Start
                  </button>

                  <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[#2b1d14]/15">
                    <label
                      htmlFor="lobby-turn-timer"
                      className="font-pixel-body text-[10px] font-bold uppercase text-[#5c4030]"
                    >
                      Turn Timer
                    </label>
                    <select
                      id="lobby-turn-timer"
                      value={
                        roomState.settings.turnTimeoutSeconds === null
                          ? 'none'
                          : String(roomState.settings.turnTimeoutSeconds)
                      }
                      onChange={(e) => handleUpdateTurnTimer(e.target.value)}
                      className="pixel-input px-2 py-1 text-xs min-h-[36px]"
                    >
                      {TURN_TIMER_OPTIONS.map((opt) => (
                        <option
                          key={opt === null ? 'none' : opt}
                          value={opt === null ? 'none' : String(opt)}
                        >
                          {formatTimerOption(opt)}
                        </option>
                      ))}
                    </select>
                  </div>
                </section>
              )}

              {/* PARTICIPANTS LIST */}
              <section className="pixel-surface-soft p-4">
                <h3 className="font-pixel-body text-[11px] font-bold uppercase tracking-wider text-[#5c4030] flex items-center gap-2 mb-3">
                  <Users className="w-4 h-4 text-[#6e523d]" />
                  Players ({roomState.participants.length})
                </h3>

                <ul className="space-y-2">
                  {roomState.participants.map((p) => {
                    const isActive = roomState.activePickerId === p.id;
                    return (
                      <li
                        key={p.id}
                        className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 border ${
                          p.hasLeft
                            ? 'border-[#2b1d14]/15 bg-[#e6dfd1]/75 opacity-70'
                            : isActive
                              ? 'border-[#b35920]/70 bg-[#f2c17d]/60'
                              : 'border-[#2b1d14]/20 bg-[#fbf4e4]/85'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`h-2.5 w-2.5 shrink-0 border border-[#2b1d14]/70 ${
                              p.hasLeft
                                ? 'bg-[#993226]'
                                : p.isConnected
                                  ? 'bg-[#4e8a5b]'
                                  : 'bg-[#cfc3ad]'
                            }`}
                            title={p.hasLeft ? 'Left' : p.isConnected ? 'Online' : 'Disconnected'}
                          />
                          <span
                            className={`text-xs font-bold truncate ${
                              isActive ? 'text-[#2b1d14]' : 'text-[#422e20]'
                            }`}
                          >
                            {p.displayName}
                          </span>
                          {p.isHost && (
                            <Crown className="w-3.5 h-3.5 shrink-0 text-[#b35920]" aria-label="Host" />
                          )}
                          {isActive && (
                            <span className="border border-[#2b1d14]/60 bg-[#d97736] px-1.5 py-0.5 font-pixel-display text-[7px] text-[#fbf4e4]">
                              BOWL
                            </span>
                          )}
                          {p.hasLeft && (
                            <span className="border border-[#993226]/40 bg-[#f8dbd6] px-1 py-0.5 font-pixel-display text-[7px] text-[#993226]">
                              LEFT
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {roomState.status === 'OPEN' && (
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-bold ${
                                p.hasSubmittedAll
                                  ? 'bg-[#e2f2df] border border-[#386843]/40 text-[#2b5234]'
                                  : 'text-[#7a5c46]'
                              }`}
                            >
                              {p.hasSubmittedAll ? (
                                <>
                                  <Check className="w-3 h-3" />
                                  {roomState.settings.slipLimitMode === 'unlimited'
                                    ? `${p.slipsSubmittedCount} ${p.slipsSubmittedCount === 1 ? 'slip' : 'slips'}`
                                    : 'Ready'}
                                </>
                              ) : (
                                <>
                                  <Pencil className="w-3 h-3" />
                                  Writing
                                </>
                              )}
                            </span>
                          )}

                          {roomState.status !== 'OPEN' && (
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-bold ${
                                p.hasLeft
                                  ? 'text-[#993226]'
                                  : p.hasDrawn
                                    ? 'bg-[#e2f2df] border border-[#386843]/40 text-[#2b5234]'
                                    : 'text-[#7a5c46]'
                              }`}
                            >
                              {p.hasLeft ? (
                                'Left'
                              ) : p.hasDrawn ? (
                                <>
                                  <Check className="w-3 h-3" />
                                  Picked
                                </>
                              ) : (
                                <>
                                  <Clock className="w-3 h-3" />
                                  Waiting
                                </>
                              )}
                            </span>
                          )}

                          {roomState.status === 'OPEN' &&
                            roomState.me.isHost &&
                            p.id !== roomState.me.playerId && (
                              <button
                                type="button"
                                onClick={() => {
                                  setError(null);
                                  socket.emit(
                                    'kick_participant',
                                    {
                                      roomCode: roomState.code,
                                      hostToken: credentials?.hostToken ?? '',
                                      targetPlayerId: p.id,
                                    },
                                    (res) => {
                                      if (!res.ok) {
                                        setError(res.error ?? 'Could not kick participant.');
                                        return;
                                      }
                                      showToast(`Removed ${p.displayName}!`);
                                    }
                                  );
                                }}
                                className="pixel-btn-sm min-h-[30px] bg-[#f8dbd6] px-2 text-[10px] font-bold text-[#993226]"
                                title={`Remove ${p.displayName}`}
                              >
                                <Trash2 className="w-3 h-3" />
                                Kick
                              </button>
                            )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            </aside>
          </div>
        </main>
      )}
    </div>
  );
}

export default App;
