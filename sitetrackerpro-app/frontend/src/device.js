import { useEffect, useState } from 'react';

// ---------------------------------------------------------------------------
// What the app is shown on.
//
// The stylesheets already re-flow by width. This module adds the missing piece: one clear name
// for the kind of device, so a screen can change its content, not only its spacing. A phone
// stacks panels that a computer shows side by side.
//
// phone    — a handset held upright or sideways (up to 640 px wide)
// tablet   — a tablet in any orientation (641 to 1023 px, or a wide touch screen)
// computer — a desk or laptop screen (1024 px and wider, with a fine pointer)
// ---------------------------------------------------------------------------

export const DEVICE_PHONE = 'phone';
export const DEVICE_TABLET = 'tablet';
export const DEVICE_COMPUTER = 'computer';

export const PHONE_MAX_WIDTH = 640;
export const TABLET_MAX_WIDTH = 1023;
// A large tablet held sideways (an iPad Pro, for one) is wider than 1023 px but still has no
// mouse, so it gets the tablet layout rather than the desk one.
const WIDE_TOUCH_MAX_WIDTH = 1180;

const hasWindow = () => typeof window !== 'undefined';

/** The device the app is on right now. */
export function detectDevice() {
  if (!hasWindow()) return DEVICE_COMPUTER;
  const width = window.innerWidth || document.documentElement.clientWidth || 0;
  if (width <= PHONE_MAX_WIDTH) return DEVICE_PHONE;
  if (width <= TABLET_MAX_WIDTH) return DEVICE_TABLET;
  const coarsePointer = typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches;
  if (coarsePointer && width <= WIDE_TOUCH_MAX_WIDTH) return DEVICE_TABLET;
  return DEVICE_COMPUTER;
}

/** Write the device onto <html data-device="…"> so CSS and any screen can read it. */
export function applyDeviceAttribute() {
  if (typeof document === 'undefined') return DEVICE_COMPUTER;
  const device = detectDevice();
  if (document.documentElement.getAttribute('data-device') !== device) {
    document.documentElement.setAttribute('data-device', device);
  }
  return device;
}

/**
 * Keep the device name current when the window is resized, the phone is turned, or the
 * pointer type changes. Returns a function that stops the watching.
 */
export function watchDevice(onChange) {
  if (!hasWindow()) return () => {};
  let frame = 0;
  const update = () => {
    if (frame) window.cancelAnimationFrame(frame);
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      const device = applyDeviceAttribute();
      if (typeof onChange === 'function') onChange(device);
    });
  };
  update();
  window.addEventListener('resize', update);
  window.addEventListener('orientationchange', update);
  const media = typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null;
  if (media && media.addEventListener) media.addEventListener('change', update);
  return () => {
    if (frame) window.cancelAnimationFrame(frame);
    window.removeEventListener('resize', update);
    window.removeEventListener('orientationchange', update);
    if (media && media.removeEventListener) media.removeEventListener('change', update);
  };
}

/** Start the detection once, at start-up. */
export function startDeviceDetection() {
  return watchDevice();
}

/** React hook: the current device name, kept up to date. */
export function useDevice() {
  const [device, setDevice] = useState(detectDevice);
  useEffect(() => watchDevice(setDevice), []);
  return device;
}

export const useIsPhone = () => useDevice() === DEVICE_PHONE;
export const useIsTablet = () => useDevice() === DEVICE_TABLET;
