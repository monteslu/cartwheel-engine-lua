// A tooltip check for a game's play or moves test (bk_tip.h): the pointer comes to rest on a HUD or table thing,
// with no click, and the tooltip must show that thing at once (bk.tip_pointer: the pointer picked what the box shows;
// bk.tip_focus: a HUD region is BK_TIP_REGION, 1024, and up). fx, fy: shares of the canvas.
import { call } from './romdev.mjs';

export async function tipHover(h, check, label, fx, fy) {
  const W = h.loaded.fbWidth || 1280, H = h.loaded.fbHeight || Math.round((W * 9) / 16);
  const before = await h.state();
  /* the pointer to rest there and 12 frames, the tooltip fields read in the same call */
  const after = (await call('input', { op: 'sequence', fields: ['bk.tip_shown', 'bk.tip_pointer', 'bk.tip_focus'],
    steps: [{ input: { ports: [{}], pointer: { x: Math.round(fx * W), y: Math.round(fy * H), left: false } }, frames: 12 }] }, h.session)).fields;
  const shown = after['bk.tip_shown'] - before['bk.tip_shown'];
  return check(shown > 0 && after['bk.tip_pointer'] === 1 && after['bk.tip_focus'] >= 1024,
    `${label}: the pointer resting on a thing at ${fx},${fy} shows its tooltip (box drawn ${shown} frames, showing thing ${after['bk.tip_focus']}, from the pointer ${after['bk.tip_pointer']})`);
}
