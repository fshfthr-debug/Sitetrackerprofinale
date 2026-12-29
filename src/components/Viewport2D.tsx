import { useEffect, useRef } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { CanvasRenderer } from '../render/CanvasRenderer';

export function Viewport2D() {
  useEngineVersion();
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const sessionId = engine.activeSessionId;
    if (!sessionId) return;
    const renderer = new CanvasRenderer(canvas, engine, sessionId);
    renderer.attach();
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      engine.wheel({ x: e.clientX - rect.left, y: e.clientY - rect.top }, e.deltaY);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onWheel);
      renderer.detach();
    };
  }, []);

  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  return (
    <canvas
      ref={ref}
      className={`viewport-canvas${engine.toolMode === 'pan' ? ' pan' : ''}${engine.markupPlacement ? ' markup' : ''}`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = pos(e);
        if (e.button === 1 || (e.button === 0 && engine.toolMode === 'pan')) {
          engine.beginPan(p);
          return;
        }
        if (e.button === 0) engine.pointerDown(p, e.shiftKey);
        else if (e.button === 2) engine.handleEnter();
      }}
      onPointerMove={(e) => engine.pointerMove(pos(e))}
      onPointerUp={(e) => engine.pointerUp(pos(e), e.shiftKey)}
      onPointerCancel={(e) => engine.pointerUp(pos(e), e.shiftKey)}
      onPointerLeave={() => engine.pointerLeave()}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
