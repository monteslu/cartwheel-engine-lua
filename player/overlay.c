/* The error panel: a Lua error on screen, in a dev cart, until the next reload that works (main.c says when).
 *
 * A dark opaque band across the top with the message in near-white on it (a contrast of about 16:1, measured by
 * tests/devloop.mjs from the picture; the floor is 4.5:1), text at 3.2% of the canvas height (the engine's floor
 * for body text is 2.4%). It appears and stays still: nothing in it moves, pulses or blinks. */
#include <stdio.h>
#include <string.h>

#include "cartwheel/render2d.h"
#include "cartwheel/ui.h"

#include "cwl.h"

void cwl_overlay_draw(const char *title, const char *text, const char *note) {
  char body[700];
  snprintf(body, sizeof body, "%s", text); /* a long message is cut, the log has all of it */
  if (strlen(text) >= sizeof body) memcpy(body + sizeof body - 4, "...", 4);
  cw_r2d_begin(NULL);
  cw_vec2 cs = cw_r2d_canvas_size();
  cw_font font = cw_ui_font_sans();
  float size = cs.y * 0.032f;
  if (size < 14) size = 14;
  float pad = size * 0.75f, bar = size * 0.25f;
  float w = cs.x - pad * 4 - bar;
  cw_text_style head = { .size = size, .color = cw_rgba(1.0f, 0.84f, 0.40f, 1), .wrap_width = w };
  cw_text_style main = { .size = size, .color = cw_rgba(0.96f, 0.96f, 0.96f, 1), .wrap_width = w };
  cw_text_style foot = { .size = size * 0.85f, .color = cw_rgba(0.80f, 0.82f, 0.86f, 1), .wrap_width = w };
  float h_head = cw_font_measure(font, title, &head).height;
  float h_main = cw_font_measure(font, body, &main).height;
  float h_foot = note && note[0] ? cw_font_measure(font, note, &foot).height + pad * 0.5f : 0;
  float h = pad * 2 + h_head + pad * 0.4f + h_main + h_foot;
  cw_r2d_rect((cw_rect){ pad, pad, cs.x - pad * 2, h }, cw_rgba(0.06f, 0.07f, 0.09f, 1));
  cw_r2d_rect((cw_rect){ pad, pad, bar, h }, cw_rgba(1.0f, 0.84f, 0.40f, 1));
  float x = pad * 2 + bar, y = pad * 2;
  cw_r2d_text(font, title, cw_v2(x, y), &head);
  y += h_head + pad * 0.4f;
  cw_r2d_text(font, body, cw_v2(x, y), &main);
  y += h_main + pad * 0.5f;
  if (h_foot > 0) cw_r2d_text(font, note, cw_v2(x, y), &foot);
  cw_r2d_end();
}
