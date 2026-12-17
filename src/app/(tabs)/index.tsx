import { useEvent } from 'expo';
import { Image } from 'expo-image';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { router, useFocusEffect, useIsFocused } from 'expo-router';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { AppState, Pressable, StyleSheet, View, type LayoutRectangle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AboveTabBar } from '@/components/above-tab-bar';
import { CaptureHelp } from '@/components/capture-help';
import { GolferBox, type PreviewFrame } from '@/components/golfer-box';
import { LevelIndicator } from '@/components/level-indicator';
import { PermissionGate } from '@/components/permission-gate';
import { SecondCameraSheet } from '@/components/second-camera-sheet';
import { Icon } from '@/components/icon';
import { IconButton } from '@/components/icon-button';
import { ClubPicker, ResultChips } from '@/components/shot-tags';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useCapturePermission } from '@/hooks/use-capture-permission';
import { useLayout } from '@/hooks/use-layout';
import { PAIRING_ERROR_CODES, useMainPeerLink } from '@/hooks/use-main-peer-link';
import { useTheme } from '@/hooks/use-theme';
import {
  clampRoi,
  FULL_BOUNDS,
  POST_ROLL_SEC,
  replaysBothAngles,
  SENSITIVITY_VALUE,
  type CaptureSettings,
  type RoiBounds,
} from '@/lib/capture-settings';
import { loadCaptureSettings, saveCaptureSettings } from '@/lib/capture-settings-store';
import { CLIP_BUFFER_OPTIONS } from '@/lib/clip-playback';
import { friendlyEngineError, friendlyEngineFailure } from '@/lib/engine-errors';
import { idlePhase, shouldDim, type IdlePhase } from '@/lib/idle';
import { previewAspect } from '@/lib/layout';
import { angleLabels, angleLink, formatSync, linkDriftSec, linkedTimeSec, type Link } from '@/lib/multicam';
import { frameRateHint, loopSeekSec, replayStartMs } from '@/lib/replay-start';
import { dimScreen, restoreScreen } from '@/lib/screen-dimmer';
import { fitRect, type ShotResult } from '@/lib/swing-notes';
import { SAVE_FAILED } from '@/lib/storage-alert';
import { clipAspect, formatTempoRatio, parseTempo, type Angle, type Tempo } from '@/lib/swing-library';
import { getSwing, latestSwing as findLatestSwing, pruneOldSwingsOnce, updateSwingNotes } from '@/lib/swing-store';
import SwingCapture, {
  SwingCaptureView,
  type ActiveFormat,
  type CaptureConfig,
  type ClipReadyEvent,
  type EngineState,
  type ExposureEvent,
  type MotionEvent,
  type NormalizedRect,
  type SoundEvent,
  type WatchStatusEvent,
} from '../../../modules/swing-capture';

function captureConfig(s: CaptureSettings): CaptureConfig {
  return {
    fps: s.fps,
    camera: s.camera,
    preRollSec: s.preRollSec,
    postRollSec: POST_ROLL_SEC,
    lookbackSec: s.lookbackSec,
    roi: s.roi,
    sensitivity: SENSITIVITY_VALUE[s.sensitivity],
    sharpMode: s.sharpMode,
    autoTrigger: true,
    impactTrigger: s.soundTrigger,
    watchMode: s.watchMode,
    savePracticeSwings: s.savePracticeSwings,
    savedSound: s.savedSound,
  };
}

const latestSwing = () => {
  const latest = findLatestSwing();
  return latest ? { id: latest.id, thumbUri: latest.thumbUri } : null;
};

/** Keeps the screen on while Capture is in front (not on the other tabs, which stay mounted). */
const KEEP_AWAKE_TAG = 'capture';

/** 0.0008 s → "1/1250 s". */
const formatShutter = (sec: number) => (sec >= 1 ? `${sec.toFixed(1)} s` : `1/${Math.round(1 / sec)} s`);

const REPLAY_RATE = 0.25;
/**
 * The replay loops until it's tapped, tagged, a new swing lands or the app goes to the background.
 * This is only a safety net for a phone left on its tripod with a replay up.
 */
const REPLAY_SAFETY_CLOSE_MS = 120_000;
/** How often the replay checks it hasn't looped back before its start point. */
const REPLAY_TICK_SEC = 0.25;
/** How often the second angle is checked against the main clip while the replay plays. */
const REPLAY_SYNC_MS = 200;
/** The hint covers the top of the frame; once recording, get out of the way. */
const HINT_VISIBLE_MS = 6_000;
/** The frame-rate fallback line shows this long, once per launch per rate. */
const FPS_HINT_MS = 8_000;
/** Which fallback rates have been pointed out this launch. */
const fpsHintShown = new Set<number>();
/** Two lines of the hint text, so the level bar and error line below don't move when it fades. */
const HINT_SLOT_HEIGHT = 48;

const SOUND_OUTCOME: Record<NonNullable<SoundEvent['reason']> | 'saved', string> = {
  saved: 'saved',
  quiet: 'too quiet',
  off: 'Auto off',
  touch: 'ignored, phone touched',
  still: 'ignored, no swing in box',
  wrist: 'ignored, no wrist swing',
  busy: 'ignored, busy',
};

function describeSound(e: SoundEvent) {
  const outcome = SOUND_OUTCOME[e.accepted ? 'saved' : (e.reason ?? 'busy')];
  const swing =
    e.motionPeak != null && e.motionThreshold != null
      ? `, swing ${e.motionPeak.toFixed(1)}%/${e.motionThreshold.toFixed(1)}%`
      : '';
  return `Last sound ${Math.round(e.levelDb)} dB (needs ${Math.round(e.minLevelDb)})${swing} · ${outcome}`;
}

/** The camera image inside the preview view: the native side letterboxes ("contain") it, upright. */
function previewFrame(view: LayoutRectangle, format: ActiveFormat | null | undefined, landscape: boolean): PreviewFrame {
  const aspect = previewAspect(format, landscape);
  let width = view.width;
  let height = width / aspect;
  if (height > view.height) {
    height = view.height;
    width = height * aspect;
  }
  return { left: (view.width - width) / 2, top: (view.height - height) / 2, width, height };
}

function instruction(state: EngineState, auto: boolean): string | null {
  switch (state) {
    case 'idle':
      return 'Starting camera…';
    case 'triggered':
    case 'exporting':
      return 'Saving your swing…';
    case 'armed':
      return auto
        ? 'Stand in the box and hit. Swings save automatically.'
        : 'Swing, then tap SAVE or press a volume button.';
    case 'standby':
      return null; // The standby card in the middle of the screen says it.
  }
}

export default function CaptureScreen() {
  const [permission, requestPermission] = useCapturePermission();

  if (!permission) return <View style={styles.black} />;
  if (!permission.granted) {
    return (
      <PermissionGate
        why="SimpleSwing records your swing with the camera and listens for the sound of impact. Nothing leaves your phone."
        canAsk={permission.canAskAgain}
        onRequest={requestPermission}
      />
    );
  }
  return <Recorder />;
}

function Recorder() {
  const theme = useTheme();
  const { isLarge, isLandscape } = useLayout();
  /** A tablet on its side: the controls move to a column on the right and the preview takes the rest. */
  const sideColumn = isLarge && isLandscape;
  const [settings, setSettings] = useState<CaptureSettings>(loadCaptureSettings);
  // Read by the focus effect so returning to the tab restarts with current preferences.
  const settingsRef = useRef(settings);
  const [error, setError] = useState<string | null>(null);
  const [clip, setClip] = useState<ClipReadyEvent | null>(null);
  /** The second camera's clip of a swing, which lands a few seconds after the main one. */
  const [arrivedAngle, setArrivedAngle] = useState<{ id: string; angle: Angle } | null>(null);
  const [lastSwing, setLastSwing] = useState(latestSwing);
  const [sessionCount, setSessionCount] = useState(0);
  const [lastSound, setLastSound] = useState<SoundEvent | null>(null);
  const [motion, setMotion] = useState<MotionEvent | null>(null);
  const [exposure, setExposure] = useState<ExposureEvent | null>(null);
  const [watch, setWatch] = useState<WatchStatusEvent>({ connected: false, sensing: false });
  const [lastWristDps, setLastWristDps] = useState<number | null>(null);
  const [lastWristTempo, setLastWristTempo] = useState<Tempo | null>(null);
  const [viewLayout, setViewLayout] = useState<LayoutRectangle | null>(null);
  // Screen y where the top controls end and the bottom bar starts; the golfer box stays between.
  const [topControlsBottom, setTopControlsBottom] = useState(0);
  const [bottomBarTop, setBottomBarTop] = useState<number | null>(null);
  const [showLevels, setShowLevels] = useState(false);
  const [showHelp, setShowHelp] = useState(!settings.seenHelp);
  const [showCameraSheet, setShowCameraSheet] = useState(false);
  const [showClubPicker, setShowClubPicker] = useState(false);
  const link = useMainPeerLink();
  const { resume: resumeLink } = link;
  /** The hint that has faded out; a different hint (new state) shows again. */
  const [fadedHint, setFadedHint] = useState<string | null>(null);
  const [fpsHint, setFpsHint] = useState<string | null>(null);
  const stateEvent = useEvent(SwingCapture, 'onStateChange');
  const state = stateEvent?.state ?? 'idle';
  const format = stateEvent?.format;

  const setUpReplayPlayer = (p: VideoPlayer) => {
    p.bufferOptions = CLIP_BUFFER_OPTIONS;
    p.loop = true;
    p.muted = true;
  };
  const player = useVideoPlayer(null, setUpReplayPlayer);
  /** The second angle, beside the main clip once it has arrived. */
  const playerB = useVideoPlayer(null, setUpReplayPlayer);
  // Only the angle of the swing being replayed (an older swing's can arrive late), and only if Settings wants both.
  const replayAngle =
    clip && replaysBothAngles(settings, isLarge) && arrivedAngle?.id === clip.id ? arrivedAngle.angle : null;
  const replayLink = useMemo(() => (clip && replayAngle ? angleLink(clip, replayAngle) : null), [clip, replayAngle]);
  /** For the main player's loop listener, which is set up before the angle arrives. */
  const replayLinkRef = useRef<Link | null>(null);

  const updateSettings = (patch: Partial<CaptureSettings>) => {
    // Merge onto what's stored: the second-camera link saves its own fields in the background.
    const next = { ...loadCaptureSettings(), ...patch };
    settingsRef.current = next;
    setSettings(next);
    saveCaptureSettings(next);
  };

  // Idle handling: dim between shots, low-power standby when nobody is around.
  const [phase, setPhase] = useState<IdlePhase>('active');
  // Set by markActive() when the tab gains focus, before the idle timer first ticks.
  const lastActivityRef = useRef(0);
  const replayOpenRef = useRef(false);
  /** Engine has actually entered standby since the last wake (to spot wakes from remote / watch). */
  const sawStandbyRef = useRef(false);
  /** The "another app has the camera" message, which goes once the engine has the camera back by itself. */
  const cameraBusyRef = useRef<string | null>(null);

  // The tabs stay mounted: idle dimming, standby and the replay only run while Capture is in front.
  const focused = useIsFocused();
  /** For event listeners: a clip can land just after leaving the tab (the engine saves a pending one on stop). */
  const focusedRef = useRef(false);

  const markActive = useCallback(() => {
    lastActivityRef.current = Date.now();
    setPhase((p) => (p === 'active' ? p : 'active'));
  }, []);

  // Run the camera only while this tab is focused, with whatever Settings now says.
  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      setError(null);
      markActive();
      activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
      const current = loadCaptureSettings();
      settingsRef.current = current;
      setSettings(current);
      // Reads the whole library, so once per launch (Settings prunes when the period changes).
      pruneOldSwingsOnce(current.autoDeleteDays);
      setLastSwing(latestSwing());
      resumeLink();
      SwingCapture.startAsync(captureConfig(current)).catch((e: unknown) => setError(friendlyEngineFailure(e)));
      return () => {
        focusedRef.current = false;
        SwingCapture.stopAsync().catch(() => {});
        deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
        setClip(null);
        // Come back awake: nothing runs the idle timer while another tab is in front.
        setPhase('active');
        restoreScreen();
      };
    }, [markActive, resumeLink])
  );

  useEffect(() => {
    const subs = [
      SwingCapture.addListener('onError', (e) => {
        if (PAIRING_ERROR_CODES.includes(e.code)) return;
        const message = friendlyEngineError(e.code, e.message);
        cameraBusyRef.current = e.code === 'E_CAMERA_BUSY' ? message : null;
        setError(message);
      }),
      // A new swing interrupts the replay so the golfer sees the latest one.
      SwingCapture.addListener('onTrigger', () => {
        markActive();
        setClip(null);
      }),
      SwingCapture.addListener('onClipReady', (c) => {
        markActive();
        setSessionCount((n) => n + 1);
        setLastSwing({ id: c.id, thumbUri: c.thumbUri });
        setError(null);
        // Tagged with the club even if Capture was left while it saved; only the replay needs the screen.
        const club = settingsRef.current.club;
        if (club && !updateSwingNotes(c.id, { club })) setError(SAVE_FAILED);
        if (focusedRef.current) setClip(c);
      }),
      // Two cameras: the replay becomes both angles side by side when the second one lands.
      SwingCapture.addListener('onAngleReady', (e) => {
        if (!focusedRef.current) return;
        const angle = getSwing(e.id)?.angle;
        if (angle) setArrivedAngle({ id: e.id, angle });
      }),
      SwingCapture.addListener('onSound', setLastSound),
      SwingCapture.addListener('onMotion', (m) => {
        setMotion(m);
        // Someone moving in the golfer box: about to swing, or stepping up from standby.
        if (m.level >= m.threshold) markActive();
      }),
      // A remote / watch press wakes the engine natively; catch up with it.
      SwingCapture.addListener('onStateChange', (e) => {
        // The camera came back after another app had it (the engine reopens it on return): drop that message.
        const busy = cameraBusyRef.current;
        if ((e.state === 'armed' || e.state === 'standby') && busy) {
          cameraBusyRef.current = null;
          setError((shown) => (shown === busy ? null : shown));
        }
        if (e.state === 'standby') sawStandbyRef.current = true;
        if (e.state === 'armed' && sawStandbyRef.current) {
          sawStandbyRef.current = false;
          markActive();
        }
        // Say once per launch (per rate) when the camera couldn't give the frame rate Settings asks for.
        const activeFps = e.format?.fps;
        if (e.state === 'armed' && activeFps != null && !fpsHintShown.has(activeFps)) {
          const hint = frameRateHint(settingsRef.current.fps, activeFps);
          if (hint) {
            fpsHintShown.add(activeFps);
            setFpsHint(hint);
          }
        }
      }),
      SwingCapture.addListener('onExposure', setExposure),
      SwingCapture.addListener('onWatchStatus', setWatch),
      SwingCapture.addListener('onWristSwing', (e) => {
        setLastWristDps(e.peakDps);
        setLastWristTempo(parseTempo(e.backswingMs, e.downswingMs));
        markActive();
      }),
      SwingCapture.addListener('onThermalDowngrade', (e) =>
        setError(`Phone is hot, dropped from ${e.fromFps} to ${e.toFps} fps`)
      ),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [markActive]);

  useEffect(() => {
    replayOpenRef.current = clip != null;
  }, [clip]);

  // Once a second, work out how idle we are (a replay on screen counts as activity).
  useEffect(() => {
    if (!focused) return;
    const timer = setInterval(() => {
      if (replayOpenRef.current) lastActivityRef.current = Date.now();
      const next = idlePhase(Date.now() - lastActivityRef.current, settingsRef.current);
      setPhase((p) => (p === next ? p : next));
    }, 1000);
    return () => clearInterval(timer);
  }, [focused]);

  // Apply the phase: screen brightness and camera power. Never from behind another screen.
  const dimOpts = { dimScreen: settings.dimScreen, autoStandby: settings.autoStandby };
  const dim = focused && shouldDim(phase, dimOpts);
  useEffect(() => {
    if (dim) dimScreen();
    else restoreScreen();
  }, [dim]);
  useEffect(() => {
    if (focused) SwingCapture.setStandby(phase === 'standby');
  }, [phase, focused]);

  // A replay left open over the camera looks like a frozen preview (the player pauses while the app
  // is in the background), so always come back to the live view.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') {
        setClip(null);
        restoreScreen();
      } else {
        markActive();
      }
    });
    return () => sub.remove();
  }, [markActive]);

  useEffect(() => {
    if (!clip) return;
    const timer = setTimeout(() => setClip(null), REPLAY_SAFETY_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [clip]);

  // The frame-rate fallback line fades by itself (it's set from the engine's state event above).
  useEffect(() => {
    if (!fpsHint) return;
    const timer = setTimeout(() => setFpsHint(null), FPS_HINT_MS);
    return () => clearTimeout(timer);
  }, [fpsHint]);

  // Show the hint whenever what it says changes; fade it once the camera is just recording.
  const hintKey = `${state}|${settings.soundTrigger}|${clip ? 'replay' : 'live'}`;
  const hintVisible = fadedHint !== hintKey;
  const hintText = clip ? 'Tap the video to go back to the camera.' : instruction(state, settings.soundTrigger);
  useEffect(() => {
    if (!hintKey.startsWith('armed|') || hintKey.endsWith('|replay')) return;
    const timer = setTimeout(() => setFadedHint(hintKey), HINT_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [hintKey]);

  // Play from just before the swing, and loop from there: expo-video's own loop restarts at 0, so
  // whenever the time wraps to before the start point, seek back to it.
  useEffect(() => {
    if (!clip) {
      player.pause();
      return;
    }
    const startSec = replayStartMs(clip, settingsRef.current.lookbackSec) / 1000;
    let cancelled = false;
    const sub = player.addListener('timeUpdate', (e) => {
      const back = loopSeekSec(e.currentTime, startSec);
      if (back == null) return;
      player.currentTime = back;
      // Take the second angle along now rather than at its next sync check.
      const link = replayLinkRef.current;
      if (link) playerB.currentTime = linkedTimeSec(back, link);
    });
    player
      .replaceAsync(clip.uri)
      .then(() => {
        if (cancelled) return;
        player.timeUpdateEventInterval = REPLAY_TICK_SEC;
        player.playbackRate = REPLAY_RATE;
        player.currentTime = startSec;
        player.play();
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [clip, player, playerB]);

  // The second angle joins the replay where the main clip is, and is kept within a frame of it
  // (two native players drift apart, and loop at slightly different moments).
  useEffect(() => {
    replayLinkRef.current = replayLink;
    if (!replayAngle || !replayLink) {
      playerB.pause();
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    playerB
      .replaceAsync(replayAngle.uri)
      .then(() => {
        if (cancelled) return;
        playerB.playbackRate = REPLAY_RATE;
        playerB.currentTime = linkedTimeSec(player.currentTime, replayLink);
        playerB.play();
        timer = setInterval(() => {
          const fix = linkDriftSec(player.currentTime, playerB.currentTime, replayLink);
          if (fix !== 0) playerB.currentTime = Math.max(0, playerB.currentTime + fix);
          if (player.playing && !playerB.playing) playerB.play();
        }, REPLAY_SYNC_MS);
      })
      // An angle that won't play: carry on with the main clip alone.
      .catch(() => setArrivedAngle(null));
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [replayAngle, replayLink, player, playerB]);

  const onSave = () => {
    if (state === 'standby') {
      markActive();
      return;
    }
    try {
      SwingCapture.trigger('manual');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const onToggleAuto = () => {
    const soundTrigger = !settingsRef.current.soundTrigger;
    SwingCapture.setImpactTrigger(soundTrigger);
    updateSettings({ soundTrigger });
  };

  const onRoiChange = (roi: NormalizedRect) => {
    const clamped = clampRoi(roi, bounds);
    SwingCapture.setRoi(clamped);
    updateSettings({ roi: clamped });
  };

  const replayTempo = clip ? parseTempo(clip.backswingMs, clip.downswingMs) : null;
  const [replayLabelA, replayLabelB] = replayAngle ? angleLabels(replayAngle) : [undefined, undefined];

  /** Tags the replayed swing with what the ball did, then goes back to the camera. */
  const tagReplay = (result: ShotResult | null) => {
    if (clip && result && !updateSwingNotes(clip.id, { result })) setError(SAVE_FAILED);
    setClip(null);
  };

  const closeHelp = () => {
    setShowHelp(false);
    if (!settingsRef.current.seenHelp) updateSettings({ seenHelp: true });
  };

  const saving = state === 'triggered' || state === 'exporting';
  const statusColor = state === 'armed' ? '#FF3B30' : saving ? '#FFB020' : '#9BA1A6';
  const statusLabel =
    state === 'armed' ? 'Recording' : saving ? 'Saving' : state === 'standby' ? 'Standby' : 'Starting';
  /** What the pill says (and reads out): the replay, or the engine's state. */
  const pillLabel = clip ? 'Replay · ¼ speed' : statusLabel;
  const frame = viewLayout ? previewFrame(viewLayout, format, isLandscape) : null;
  // With the controls beside the preview nothing covers its bottom edge.
  const bottomLimit = sideColumn ? (viewLayout ? viewLayout.height + BOX_GAP : null) : bottomBarTop;
  const bounds: RoiBounds =
    frame && bottomLimit != null
      ? {
          minY: Math.max(0, (topControlsBottom + BOX_GAP - frame.top) / frame.height),
          maxY: Math.min(1, (bottomLimit - BOX_GAP - frame.top) / frame.height),
        }
      : FULL_BOUNDS;
  // What the box (and the motion gate) actually uses on this screen.
  const effectiveRoi = clampRoi(settings.roi, bounds);
  const roiKey = `${effectiveRoi.x}|${effectiveRoi.y}|${effectiveRoi.width}|${effectiveRoi.height}`;

  // The stored box may not fit this screen's clear area; keep the motion gate on what's drawn.
  useEffect(() => {
    if (state !== 'armed') return;
    const [x, y, width, height] = roiKey.split('|').map(Number);
    SwingCapture.setRoi({ x, y, width, height });
  }, [roiKey, state]);

  // The preview (and everything drawn on it) stops where the side column starts.
  const previewArea = sideColumn ? [StyleSheet.absoluteFill, styles.besideColumn] : StyleSheet.absoluteFill;

  return (
    <View style={styles.black} onTouchStart={markActive}>
      <SwingCaptureView style={previewArea} onLayout={(e) => setViewLayout(e.nativeEvent.layout)} />

      {frame && !clip && (
        <GolferBox
          frame={frame}
          bounds={bounds}
          roi={effectiveRoi}
          onChange={onRoiChange}
          active={!!motion && motion.level >= motion.threshold}
          activeColor={theme.accent}
        />
      )}

      {state === 'standby' && !clip && (
        <View style={[styles.standby, sideColumn && { right: SIDE_COLUMN + Spacing.five }]} pointerEvents="none">
          <ThemedText style={styles.standbyTitle}>Standby</ThemedText>
          <ThemedText style={styles.standbyText}>Step into the box or tap the screen to resume recording.</ThemedText>
        </View>
      )}

      {clip && (
        <View style={[previewArea, styles.replay]}>
          <ReplayPane player={player} aspect={clipAspect(clip)} label={replayLabelA} />
          {replayAngle && <ReplayPane player={playerB} aspect={clipAspect(replayAngle)} label={replayLabelB} />}
          {/* On top, not around: the native video view swallows touches on Android. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close replay"
            style={StyleSheet.absoluteFill}
            onPress={() => setClip(null)}
          />
          {viewLayout && bottomBarTop != null && (
            <View style={[styles.tagPanel, { bottom: sideColumn ? Spacing.three : viewLayout.height - bottomBarTop + BOX_GAP }]}>
              <View style={styles.tagHeader}>
                <ThemedText style={styles.tagTitle}>
                  {settings.club ? `How was that ${settings.club}?` : 'How was it?'}
                </ThemedText>
                {replayTempo && <ThemedText style={styles.tagTempo}>{`Tempo ${formatTempoRatio(replayTempo)}`}</ThemedText>}
                <View style={styles.flex} />
                <Pressable accessibilityRole="button" onPress={() => tagReplay(null)} hitSlop={{ top: 12, bottom: 12, left: 16, right: 16 }}>
                  <ThemedText style={styles.skip}>Skip</ThemedText>
                </Pressable>
              </View>
              <ResultChips value={null} onChange={tagReplay} onDark size="lg" />
            </View>
          )}
        </View>
      )}

      {/* Top: status + one instruction. Tap the pill for live levels. */}
      <SafeAreaView edges={['top']} style={[styles.top, sideColumn && styles.besideColumn]} pointerEvents="box-none">
        <View
          style={styles.topRow}
          pointerEvents="box-none"
          onLayout={(e) => setTopControlsBottom(e.nativeEvent.layout.y + e.nativeEvent.layout.height)}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${pillLabel}${watch.sensing && !clip ? ', watch sensing swings' : ''}. Show levels`}
            onPress={() => setShowLevels((v) => !v)}
            style={styles.pill}>
            <View style={[styles.dot, { backgroundColor: statusColor }]} />
            <ThemedText style={styles.pillText}>{pillLabel}</ThemedText>
            {/* The watch is sensing swings. Status, so it lives in the pill after a divider, never in a
                round button of its own: round buttons are the things to press. */}
            {watch.sensing && !clip && (
              <>
                <View style={styles.pillDivider} />
                <Icon name="mci:watch" size={20} color={theme.accent} />
              </>
            )}
          </Pressable>
          <View style={styles.flex} />
          <View style={styles.topButtons} pointerEvents="box-none">
            {/* The club in hand: an icon until one is chosen, then its name. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={settings.club ? `Club: ${settings.club}. Change club` : 'Choose club'}
              onPress={() => setShowClubPicker(true)}
              hitSlop={6}
              style={styles.roundButton}>
              {settings.club ? (
                <ThemedText style={styles.clubText} maxFontSizeMultiplier={1.2} numberOfLines={1}>
                  {settings.club}
                </ThemedText>
              ) : (
                <Icon name="mci:golf" size={22} color="#fff" />
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                link.connected ? 'Second camera, connected' : link.enabled ? 'Second camera, searching' : 'Second camera'
              }
              onPress={() => {
                if (!link.enabled) link.turnOn();
                setShowCameraSheet(true);
              }}
              hitSlop={6}
              style={styles.roundButton}>
              <Icon name="ion:videocam-outline" size={22} color="#fff" />
              {link.enabled && (
                <View style={[styles.statusDot, { backgroundColor: link.connected ? theme.accent : '#FFB020' }]} />
              )}
            </Pressable>
            <IconButton icon="ion:help" accessibilityLabel="How it works" onDark size={40} onPress={() => setShowHelp(true)} />
          </View>
        </View>
        {/* A fixed slot: the hint fades, but the level bar and error line below stay put. */}
        <View style={styles.hintSlot} pointerEvents="none">
          {hintVisible && hintText && (
            <Animated.View entering={FadeIn} exiting={FadeOut}>
              <ThemedText type="small" style={styles.instruction}>
                {hintText}
              </ThemedText>
            </Animated.View>
          )}
        </View>
        {fpsHint && !clip && (
          <ThemedText type="small" style={styles.instruction} pointerEvents="none">
            {fpsHint}
          </ThemedText>
        )}
        <LevelIndicator active={focused && !clip && state !== 'standby'} landscape={isLandscape} />
        {error && (
          <ThemedText type="small" style={[styles.instruction, styles.error]} pointerEvents="none">
            {error}
          </ThemedText>
        )}
        {showLevels && (
          <View style={styles.levels} pointerEvents="none">
            {format && (
              <ThemedText type="small" style={styles.levelText}>
                {`Camera ${format.height}×${format.width} @ ${format.fps} fps${format.highSpeed ? ' (high-speed)' : ''}`}
              </ThemedText>
            )}
            <ThemedText type="small" style={styles.levelText}>
              {!watch.connected
                ? 'Watch: not connected'
                : watch.sensing
                  ? `Watch: sensing swings${lastWristDps ? ` · last ${lastWristDps}°/s` : ''}${
                      lastWristTempo ? ` · tempo ${formatTempoRatio(lastWristTempo)}` : ''
                    }`
                  : 'Watch: connected (tap to save)'}
            </ThemedText>
            {link.enabled && (
              <ThemedText type="small" style={styles.levelText}>
                {link.connected
                  ? `2nd camera: ${link.status?.peerName ?? 'connected'} · ${link.status?.peerState ?? '…'}${
                      formatSync(link.status?.syncMs ?? null) ? ` · sync ${formatSync(link.status?.syncMs ?? null)}` : ''
                    }`
                  : '2nd camera: searching…'}
              </ThemedText>
            )}
            {exposure && (
              <ThemedText type="small" style={styles.levelText}>
                {`Shutter ${formatShutter(exposure.shutterSec)}${exposure.iso ? ` · ISO ${exposure.iso}` : ''}${
                  exposure.shutterSec > 1 / 1000 ? ' (club may blur)' : ''
                }`}
              </ThemedText>
            )}
            <ThemedText type="small" style={styles.levelText}>
              {motion
                ? `Movement in box ${motion.level.toFixed(1)}% (swing needs ${motion.threshold.toFixed(1)}%)`
                : 'Movement in box: measuring…'}
            </ThemedText>
            <ThemedText type="small" style={styles.levelText}>
              {lastSound ? describeSound(lastSound) : 'No sharp sounds yet'}
            </ThemedText>
          </View>
        )}
      </SafeAreaView>

      {/* Bottom: camera-style controls, kept to the edge so the frame stays clear (a column on the right of a tablet on its side). */}
      <AboveTabBar
        style={sideColumn ? styles.sideBarHost : styles.bottomHost}
        pointerEvents="box-none"
        onLayout={(e) => setBottomBarTop(e.nativeEvent.layout.y)}>
        <View style={sideColumn ? styles.sideBar : styles.bottom} pointerEvents="box-none">
        <Pressable
          accessibilityRole="switch"
          accessibilityState={{ checked: settings.soundTrigger }}
          accessibilityLabel="Auto-save when a ball is hit"
          onPress={onToggleAuto}
          style={[styles.sideControl, styles.autoChip, settings.soundTrigger && { borderColor: theme.accent }]}>
          <ThemedText
            style={[styles.autoTitle, settings.soundTrigger && { color: theme.accent }]}
            maxFontSizeMultiplier={1.3}>
            AUTO
          </ThemedText>
          <ThemedText style={styles.autoState} maxFontSizeMultiplier={1.3}>
            {settings.soundTrigger ? 'On' : 'Off'}
          </ThemedText>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={state === 'standby' ? 'Wake the camera' : `Save the last ${settings.lookbackSec} seconds`}
          disabled={state !== 'armed' && state !== 'standby'}
          onPress={onSave}
          style={({ pressed }) => [
            styles.saveButton,
            {
              backgroundColor: theme.accent,
              opacity: state !== 'armed' && state !== 'standby' ? 0.4 : pressed ? 0.7 : 1,
            },
          ]}>
          <ThemedText style={styles.saveLabel} maxFontSizeMultiplier={1.3}>
            SAVE
          </ThemedText>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            lastSwing ? `Open last swing. ${sessionCount} saved this session` : 'No swings saved yet'
          }
          disabled={!lastSwing}
          onPress={() => lastSwing && router.push({ pathname: '/swing/[id]', params: { id: lastSwing.id } })}
          style={[styles.sideControl, styles.thumb]}>
          {lastSwing?.thumbUri && (
            <View style={styles.thumbClip}>
              <Image source={lastSwing.thumbUri} style={StyleSheet.absoluteFill} contentFit="cover" />
            </View>
          )}
          {sessionCount > 0 && (
            <View style={styles.countBadge}>
              <ThemedText style={styles.countText} maxFontSizeMultiplier={1.3}>
                {sessionCount}
              </ThemedText>
            </View>
          )}
        </Pressable>
        </View>
      </AboveTabBar>

      <CaptureHelp visible={showHelp} onClose={closeHelp} lookbackSec={settings.lookbackSec} />
      <ClubPicker
        visible={showClubPicker}
        value={settings.club}
        onChange={(club) => updateSettings({ club })}
        onClose={() => setShowClubPicker(false)}
      />
      <SecondCameraSheet
        visible={showCameraSheet}
        status={link.status}
        peers={link.peers}
        connecting={link.connecting}
        connectError={link.connectError}
        codeRequest={link.codeRequest}
        onPick={link.pick}
        onSubmitCode={link.submitCode}
        onCancelCode={link.cancelCode}
        onStop={() => {
          link.turnOff();
          setShowCameraSheet(false);
        }}
        onClose={() => setShowCameraSheet(false)}
      />
    </View>
  );
}

const SIDE = 56;
/** The controls column beside the preview on a large landscape screen (the SAVE button plus padding). */
const SIDE_COLUMN = 128;
/** Space between the golfer box and the controls above / below it. */
const BOX_GAP = 12;
const SCRIM = 'rgba(0,0,0,0.55)';
/** Neutral chip colour for the session count over the camera. */
const COUNT_CHIP = '#4A4E55';

/** One clip of the replay: the main clip alone, or one of two angles side by side with a label on its picture. */
function ReplayPane({ player, aspect, label }: { player: VideoPlayer; aspect: number; label?: string }) {
  // The label sits on the picture's corner, not in the letterbox bars around it.
  const [corner, setCorner] = useState({ x: 0, y: 0 });
  return (
    <View
      style={styles.replayPane}
      onLayout={(e) => {
        const r = fitRect(e.nativeEvent.layout.width, e.nativeEvent.layout.height, aspect);
        setCorner({ x: r.x, y: r.y });
      }}>
      <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls={false} />
      {label ? (
        <View style={[styles.replayLabel, { top: corner.y + Spacing.two, left: corner.x + Spacing.two }]}>
          <ThemedText style={styles.replayLabelText} maxFontSizeMultiplier={1.3}>
            {label}
          </ThemedText>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  black: { flex: 1, backgroundColor: '#000' },
  replay: { flexDirection: 'row', backgroundColor: '#000' },
  replayPane: { flex: 1, overflow: 'hidden' },
  replayLabel: {
    position: 'absolute',
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
    borderRadius: Spacing.two,
  },
  replayLabelText: { color: '#fff', fontSize: 12, lineHeight: 16, fontWeight: '700' },
  besideColumn: { right: SIDE_COLUMN },
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: Spacing.three, gap: Spacing.one },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: Spacing.two },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one + 2,
    borderRadius: 20,
    backgroundColor: SCRIM,
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  pillText: { color: '#fff', fontWeight: '600', fontSize: 15, lineHeight: 20 },
  pillDivider: { width: StyleSheet.hairlineWidth * 2, height: 16, backgroundColor: 'rgba(255,255,255,0.35)' },
  flex: { flex: 1 },
  topButtons: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  roundButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: SCRIM,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clubText: { color: '#fff', fontWeight: '800', fontSize: 14, lineHeight: 18 },
  statusDot: { position: 'absolute', top: 6, right: 6, width: 9, height: 9, borderRadius: 5, borderWidth: 1.5, borderColor: '#000' },
  hintSlot: { minHeight: HINT_SLOT_HEIGHT, justifyContent: 'flex-start' },
  instruction: {
    alignSelf: 'flex-start',
    color: '#fff',
    backgroundColor: SCRIM,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: Spacing.one,
    borderRadius: Spacing.two,
    overflow: 'hidden',
  },
  error: { color: '#FF8A80' },
  tagPanel: {
    position: 'absolute',
    left: Spacing.three,
    right: Spacing.three,
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Spacing.four,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  tagHeader: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.two },
  tagTitle: { color: '#fff', fontWeight: '700', fontSize: 17, lineHeight: 22 },
  tagTempo: { color: 'rgba(255,255,255,0.75)', fontSize: 14, lineHeight: 20 },
  skip: { color: 'rgba(255,255,255,0.85)', fontWeight: '600', fontSize: 15, lineHeight: 20 },
  standby: {
    position: 'absolute',
    left: Spacing.five,
    right: Spacing.five,
    top: '38%',
    alignItems: 'center',
    gap: Spacing.two,
    padding: Spacing.four,
    borderRadius: Spacing.four,
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
  standbyTitle: { color: '#fff', fontSize: 24, lineHeight: 30, fontWeight: '700' },
  standbyText: { color: '#fff', textAlign: 'center' },
  levels: { alignSelf: 'flex-start', backgroundColor: SCRIM, borderRadius: Spacing.two, padding: Spacing.two, gap: 2 },
  levelText: { color: '#fff', fontSize: 12, lineHeight: 16 },
  // Hosts pin the controls to the edge and keep them clear of the iOS tab bar (AboveTabBar).
  bottomHost: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  sideBarHost: { position: 'absolute', top: 0, right: 0, bottom: 0, width: SIDE_COLUMN },
  bottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  sideBar: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.five,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  sideControl: { width: SIDE, height: SIDE, borderRadius: 12 },
  autoChip: {
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.5)',
    backgroundColor: SCRIM,
    alignItems: 'center',
    justifyContent: 'center',
  },
  autoTitle: { color: '#fff', fontWeight: '800', fontSize: 12, lineHeight: 15 },
  autoState: { color: '#fff', fontSize: 12, lineHeight: 15 },
  saveButton: {
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 4,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveLabel: { color: '#fff', fontWeight: '800', fontSize: 15, lineHeight: 18 },
  thumb: {
    overflow: 'visible',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.8)',
    backgroundColor: SCRIM,
  },
  thumbClip: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 10, overflow: 'hidden' },
  countBadge: {
    position: 'absolute',
    top: -8,
    right: -8,
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
    // A count, not a state: neutral, like a chip, with white text.
    backgroundColor: COUNT_CHIP,
    borderWidth: 1.5,
    borderColor: '#000',
  },
  countText: { color: '#fff', fontWeight: '700', fontSize: 12, lineHeight: 16 },
});
