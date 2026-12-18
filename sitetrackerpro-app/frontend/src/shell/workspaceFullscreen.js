import { useEffect, useState } from 'react';

// One shared Full Screen state for the whole workspace. The shell, the command bar and every
// module toolbar subscribe to the same value, so any button can enter and Esc or any button can
// leave. The document class lets CSS lift the workspace to 100vw x 100vh without inline styles.

let active = false;
const subscribers = new Set();

export function isWorkspaceFullscreen() {
  return active;
}

export function subscribeWorkspaceFullscreen(callback) {
  subscribers.add(callback);
  return () => subscribers.delete(callback);
}

export function setWorkspaceFullscreen(next) {
  const value = Boolean(next);
  if (value === active) return;
  active = value;
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('workspace-fullscreen', active);
  }
  subscribers.forEach(callback => {
    try { callback(active); } catch (err) { /* one listener must not block the rest */ }
  });
}

export function toggleWorkspaceFullscreen() {
  setWorkspaceFullscreen(!active);
}

export function useWorkspaceFullscreen() {
  const [fullscreen, setFullscreen] = useState(isWorkspaceFullscreen());
  useEffect(() => subscribeWorkspaceFullscreen(setFullscreen), []);
  return { fullscreen, toggle: toggleWorkspaceFullscreen };
}

const workspaceFullscreen = {
  isWorkspaceFullscreen,
  subscribeWorkspaceFullscreen,
  setWorkspaceFullscreen,
  toggleWorkspaceFullscreen
};

export default workspaceFullscreen;
