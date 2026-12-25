import { useEffect, useRef, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { registerCommandFocus } from '../ui/focus';

export function CommandLine() {
  useEngineVersion();
  const [value, setValue] = useState('');
  const [histIndex, setHistIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const unregister = registerCommandFocus((prefix) => {
      if (prefix) setValue((v) => v + prefix);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          const len = el.value.length;
          el.setSelectionRange(len, len);
        }
      });
    });
    inputRef.current?.focus();
    return unregister;
  }, []);

  const submit = () => {
    engine.submitInput(value);
    setValue('');
    setHistIndex(-1);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      engine.handleEscape();
      setValue('');
      setHistIndex(-1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const h = engine.inputHistory;
      if (!h.length) return;
      const idx = histIndex < 0 ? h.length - 1 : Math.max(0, histIndex - 1);
      setHistIndex(idx);
      setValue(h[idx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const h = engine.inputHistory;
      if (histIndex < 0) return;
      const idx = histIndex + 1;
      if (idx >= h.length) {
        setHistIndex(-1);
        setValue('');
      } else {
        setHistIndex(idx);
        setValue(h[idx]);
      }
    }
  };

  const active = engine.activeCommandName;
  const lastMsg = engine.messages[engine.messages.length - 1];

  return (
    <div className="cmdline">
      <div className="cmd-echo">
        {lastMsg ? (
          <span className={`msg ${lastMsg.level}`}>{lastMsg.text}</span>
        ) : (
          <span className="muted">
            Ready. Type <code>HELP</code> for commands. Example: <code>LINE</code>, then click points or type{' '}
            <code>0,0</code> and <code>10,10</code>.
          </span>
        )}
      </div>
      <div className="cmd-row">
        <span className={`cmd-prompt${active ? ' active' : ''}`}>{engine.promptText || 'Command:'}</span>
        <input
          id="cmd-input"
          ref={inputRef}
          className="cmd-input"
          value={value}
          spellCheck={false}
          autoComplete="off"
          placeholder={
            active
              ? 'Type coordinates or a value, or pick in the drawing (Esc cancels)'
              : 'Type a command or coordinates: x,y  @dx,dy  @dist<angle'
          }
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {active && (
          <span className="cmd-state">
            ● {active} active — Esc cancels, Enter confirms
          </span>
        )}
      </div>
    </div>
  );
}
