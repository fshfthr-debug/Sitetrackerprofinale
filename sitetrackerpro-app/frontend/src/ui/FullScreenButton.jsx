import React from 'react';
import Icon from './Icon';
import { useWorkspaceFullscreen } from '../shell/workspaceFullscreen';
import { tr } from '../i18n/ui';

export default function FullScreenButton({ className = 'btn btn-sm', showLabel = true }) {
  const { fullscreen, toggle } = useWorkspaceFullscreen();
  const label = fullscreen ? tr('Exit Full Screen') : tr('Full Screen');
  return (
    <button
      type="button"
      className={`fullscreen-toggle-btn ${className}`}
      onClick={toggle}
      title={`${label} (Esc)`}
      aria-label={label}
      aria-pressed={fullscreen}
    >
      <Icon name={fullscreen ? 'minimize' : 'maximize'} size={12} />
      {showLabel && <span>{label}</span>}
    </button>
  );
}
