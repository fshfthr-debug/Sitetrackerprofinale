import { DrawingEngine } from '../src/engine/engine';
import { CanvasRenderer } from '../src/render/CanvasRenderer';

const N = 50000;

const ctx = new Proxy({} as any, {
  get(_t, p) {
    if (p === 'measureText') return () => ({ width: 0 });
    return () => {};
  },
});

const canvas = {
  getContext: () => ctx,
  getBoundingClientRect: () => ({ width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600 }),
  width: 0,
  height: 0,
  addEventListener: () => {},
  removeEventListener: () => {},
} as any;

const engine = new DrawingEngine();
engine.newDrawing();
const sessionId = engine.activeSessionId!;
engine.setViewport(sessionId, 800, 600);

// Large drawing: mix of on-screen and far off-screen entities.
for (let i = 0; i < N; i++) {
  const x = (i % 2 === 0) ? (i % 800) : 100000 + (i % 800);
  const y = (i % 2 === 0) ? (i % 600) : 100000 + (i % 600);
  engine.doc.addEntity({ kind: 'line', a: { x, y }, b: { x: x + 10, y: y + 10 } });
}

const cull = process.env.CULL !== '0';
const renderer = new CanvasRenderer(canvas, engine, sessionId, cull ? 64 : Infinity);

const runs = 5;
const times: number[] = [];
for (let r = 0; r < runs; r++) {
  const t0 = performance.now();
  (renderer as any).draw();
  times.push(performance.now() - t0);
}
const avg = times.reduce((a, b) => a + b, 0) / times.length;
console.log(`culling=${cull} entities=${N} runs=${runs}`);
console.log(`draw times ms: ${times.map((t) => t.toFixed(2)).join(', ')}`);
console.log(`average ms: ${avg.toFixed(2)}`);
