import { Platform } from 'react-native';

import type { CameraFacing, CameraView, NormalizedRect, WatchMode } from '../../modules/swing-capture/src/SwingCapture.types';
import { CLUBS, type Club } from './swing-notes';

export type Sensitivity = 'low' | 'medium' | 'high';

/** Capture preferences that survive restarts. */
export type CaptureSettings = {
  /** Golfer box in normalised preview coordinates. */
  roi: NormalizedRect;
  /** Auto-save on impact sound. */
  soundTrigger: boolean;
  /** The "How it works" card has been shown once. */
  seenHelp: boolean;
  /** Requested capture rate; the camera falls back to the best it supports. */
  fps: 60 | 120 | 240;
  /** Auto-saved clips: seconds kept before impact (1.5 s after is fixed). */
  preRollSec: 2 | 3 | 4;
  /** SAVE / remote / watch: seconds kept, ending when pressed. */
  lookbackSec: 4 | 6 | 8;
  /** How loud a strike must be to count. */
  sensitivity: Sensitivity;
  /** Which camera films: the back one, or the front one so the golfer can watch the screen. */
  camera: CameraFacing;
  /** Favour a faster shutter (crisper club) at the cost of a slightly darker image. */
  sharpMode: boolean;
  /** Delete clips older than this many days; 0 keeps everything. */
  autoDeleteDays: 0 | 7 | 30;
  /** Dim the screen between shots. */
  dimScreen: boolean;
  /** Low-power camera standby when nobody has been in the golfer box for a while. */
  autoStandby: boolean;
  /** How the watch is used (see WatchMode). */
  watchMode: WatchMode;
  /** With the watch sensing, also save swings without an impact sound. */
  savePracticeSwings: boolean;
  /** Main phone: look for (and reconnect to) a second phone filming another angle. */
  secondCamera: boolean;
  /** The camera phone last connected, reconnected to automatically when it's found again. */
  lastCameraName: string | null;
  /** That camera phone's pairing code (6 digits), so reconnecting doesn't ask for it again. */
  lastCameraCode: string | null;
  /**
   * Main phone: the replay after a swing shows both angles side by side (off: the main clip only).
   * Null until the user chooses: on for a tablet, off for a phone (see replaysBothAngles).
   */
  replayBothAngles: boolean | null;
  /** This phone's angle when it's used as the second camera. */
  cameraView: CameraView;
  /** The club in hand: every saved swing is tagged with it until it's changed. */
  club: Club | null;
  /** A soft chime when a swing is saved (follows the phone's silent switch). */
  savedSound: boolean;
};

export const FPS_OPTIONS = [60, 120, 240] as const;

export type FpsChoice = { value: CaptureSettings['fps']; label: string; disabled: boolean };

/**
 The frame-rate choices for a camera that reports `supported` (null or empty: not known yet, so
 offer all). 60 means normal-speed video, the best rate up to 60 the camera has, and is labelled with
 that rate (many phones top out at 30 outside slow motion). 120 and 240 are slow motion and are
 disabled when the camera can't do them.
 */
export function fpsChoices(supported: readonly number[] | null): FpsChoice[] {
  const known = supported != null && supported.length > 0;
  const normal = known ? Math.max(0, ...supported.filter((f) => f <= 60)) : 60;
  return FPS_OPTIONS.map((fps) =>
    fps === 60
      ? { value: fps, label: `${normal || 60} fps`, disabled: false }
      : { value: fps, label: `${fps} fps`, disabled: known && !supported.includes(fps) }
  );
}

/**
 The choice that will actually record for a saved preference: the highest available one up to it,
 as the camera falls back. The preference itself is kept (the other camera may support it).
 */
export function effectiveFps(fps: CaptureSettings['fps'], choices: readonly FpsChoice[]): CaptureSettings['fps'] {
  const usable = choices.filter((c) => !c.disabled && c.value <= fps);
  return usable.length > 0 ? usable[usable.length - 1].value : FPS_OPTIONS[0];
}
export const CAMERA_OPTIONS = ['back', 'front'] as const;
export const PRE_ROLL_OPTIONS = [2, 3, 4] as const;
export const LOOKBACK_OPTIONS = [4, 6, 8] as const;
export const SENSITIVITY_OPTIONS = ['low', 'medium', 'high'] as const;
export const AUTO_DELETE_OPTIONS = [0, 7, 30] as const;
export const WATCH_MODE_OPTIONS = ['auto', 'tap', 'off'] as const;
export const CAMERA_VIEW_OPTIONS = ['faceOn', 'dtl'] as const;

/** Detector sensitivity (0..1) for each user-facing level. */
export const SENSITIVITY_VALUE: Record<Sensitivity, number> = { low: 0.2, medium: 0.5, high: 0.8 };

/** Seconds recorded after an impact. Covers the finish; not worth a setting. */
export const POST_ROLL_SEC = 1.5;

/** Centre of the frame, most of the height: where a golfer stands when the phone is set up per the guide. */
export const DEFAULT_ROI: NormalizedRect = { x: 0.25, y: 0.1, width: 0.5, height: 0.85 };

export const DEFAULT_SETTINGS: CaptureSettings = {
  roi: DEFAULT_ROI,
  soundTrigger: true,
  seenHelp: false,
  fps: 120,
  camera: 'back',
  preRollSec: 3,
  lookbackSec: 6,
  // iPhone and iPad microphones read a strike quieter than the Android phones Medium was tuned on
  // (first iPad test: High caught swings Medium missed).
  sensitivity: Platform.OS === 'ios' ? 'high' : 'medium',
  sharpMode: false,
  autoDeleteDays: 0,
  dimScreen: true,
  autoStandby: true,
  watchMode: 'auto',
  savePracticeSwings: false,
  secondCamera: false,
  lastCameraName: null,
  lastCameraCode: null,
  replayBothAngles: null,
  // The main phone usually sits down the line, where the golfer box works best.
  cameraView: 'faceOn',
  club: null,
  savedSound: true,
};

/** Whether the replay shows both angles: the user's choice, else only where two fit (a tablet, an unfolded foldable). */
export const replaysBothAngles = (s: Pick<CaptureSettings, 'replayBothAngles'>, largeScreen: boolean) =>
  s.replayBothAngles ?? largeScreen;

/** Smallest golfer box, as a fraction of the preview on each axis. */
export const MIN_ROI_SIZE = 0.15;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Vertical band of the preview not covered by on-screen controls, normalised 0..1. */
export type RoiBounds = { minY: number; maxY: number };

export const FULL_BOUNDS: RoiBounds = { minY: 0, maxY: 1 };

/** Keeps a box inside [bounds] (the clear part of the preview) and at least MIN_ROI_SIZE on each side. */
export function clampRoi(r: NormalizedRect, bounds: RoiBounds = FULL_BOUNDS): NormalizedRect {
  const span = Math.max(MIN_ROI_SIZE, bounds.maxY - bounds.minY);
  const width = clamp(r.width, MIN_ROI_SIZE, 1);
  const height = clamp(r.height, MIN_ROI_SIZE, span);
  return {
    x: clamp(r.x, 0, 1 - width),
    y: clamp(r.y, bounds.minY, bounds.minY + span - height),
    width,
    height,
  };
}

function isRoi(v: unknown): v is NormalizedRect {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return ['x', 'y', 'width', 'height'].every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]));
}

function oneOf<T>(options: readonly T[], value: unknown, fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

/** A camera phone's pairing code: exactly six digits, as it shows them. */
export const PAIRING_CODE_LENGTH = 6;

export const isPairingCode = (v: unknown): v is string => typeof v === 'string' && /^\d{6}$/.test(v);

/** What the user typed ("482 913", "482-913") → the code's digits, at most six. */
export const pairingCodeDigits = (input: string) => input.replace(/\D/g, '').slice(0, PAIRING_CODE_LENGTH);

const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);

/** Parses stored settings, falling back to defaults for anything missing or malformed. */
export function parseSettings(json: string | null): CaptureSettings {
  if (!json) return DEFAULT_SETTINGS;
  let raw: Record<string, unknown>;
  try {
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_SETTINGS;
    raw = parsed;
  } catch {
    return DEFAULT_SETTINGS;
  }
  const d = DEFAULT_SETTINGS;
  return {
    roi: isRoi(raw.roi) ? clampRoi(raw.roi) : d.roi,
    soundTrigger: bool(raw.soundTrigger, d.soundTrigger),
    seenHelp: bool(raw.seenHelp, d.seenHelp),
    fps: oneOf(FPS_OPTIONS, raw.fps, d.fps),
    camera: oneOf(CAMERA_OPTIONS, raw.camera, d.camera),
    preRollSec: oneOf(PRE_ROLL_OPTIONS, raw.preRollSec, d.preRollSec),
    lookbackSec: oneOf(LOOKBACK_OPTIONS, raw.lookbackSec, d.lookbackSec),
    sensitivity: oneOf(SENSITIVITY_OPTIONS, raw.sensitivity, d.sensitivity),
    sharpMode: bool(raw.sharpMode, d.sharpMode),
    autoDeleteDays: oneOf(AUTO_DELETE_OPTIONS, raw.autoDeleteDays, d.autoDeleteDays),
    dimScreen: bool(raw.dimScreen, d.dimScreen),
    autoStandby: bool(raw.autoStandby, d.autoStandby),
    watchMode: oneOf(WATCH_MODE_OPTIONS, raw.watchMode, d.watchMode),
    savePracticeSwings: bool(raw.savePracticeSwings, d.savePracticeSwings),
    secondCamera: bool(raw.secondCamera, d.secondCamera),
    lastCameraName: typeof raw.lastCameraName === 'string' ? raw.lastCameraName : d.lastCameraName,
    lastCameraCode: isPairingCode(raw.lastCameraCode) ? raw.lastCameraCode : d.lastCameraCode,
    replayBothAngles: typeof raw.replayBothAngles === 'boolean' ? raw.replayBothAngles : d.replayBothAngles,
    cameraView: oneOf(CAMERA_VIEW_OPTIONS, raw.cameraView, d.cameraView),
    club: oneOf<Club | null>(CLUBS, raw.club, d.club),
    savedSound: bool(raw.savedSound, d.savedSound),
  };
}
