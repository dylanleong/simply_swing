// Re-export the native module (iOS and Android only).
export { default } from './src/SwingCaptureModule';
export { default as SwingCaptureView } from './src/SwingCaptureView';
export { useCapturePermissions } from './src/useCapturePermissions';
export * from './src/SwingCapture.types';
