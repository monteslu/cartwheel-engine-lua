// debugging aid (not kept): which meshes are visible at a finished game, and where
import { openCart } from './lib/romdev.mjs';
const h = await openCart('tramontane_auto', { gpu: 'gl', build: process.argv[2] || 'c', tag: 'dbg' });
try {
  await h.step(1000 - h.frame);
  const names = ['Table', 'TableTop', 'Chart', 'FrameN', 'Base', 'Corner0', ...Array.from({ length: 10 }, (_, i) => `Ship${i}`), 'Ghost00', 'Ghost01', 'Ghost10', 'Ghost11',
    ...Array.from({ length: 16 }, (_, i) => `Card${i}`), 'Ring0', 'Ring1', 'Sink0', 'Sink1', 'Dot0', 'Dot1', 'Cursor', 'Last', 'CardFrame0', 'CardFrame1', 'CardFrame2'];
  const vis = [];
  for (const n of names) {
    const v = await h.command(`get World/${n} visible`).catch((e) => ({ err: e.message }));
    const val = v.values ? v.values.visible.value : v.value ?? JSON.stringify(v);
    if (String(val) !== 'false') {
      const p = await h.command(`get World/${n} position`), r = await h.command(`get World/${n} rotation`), s = await h.command(`get World/${n} scale`);
      const g = (x) => (x.values ? Object.values(x.values)[0].value : x.value);
      vis.push(`${n}: visible ${val} pos ${g(p)} rot ${g(r)} scale ${g(s)}`);
    }
  }
  console.log(vis.join('\n'));
  console.log(JSON.stringify(await h.command('grounding 0.03')).slice(0, 1500));
} finally { await h.close(); }
