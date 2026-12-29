// Live pictures from other programs on this computer or network, for SoupTV:
// Spout (Windows, a texture shared on the graphics card) and NDI (the runtime
// that NDI's own installer puts on the computer; nothing of it is in here).
#ifndef PLUGINHOST_VIDEO_H
#define PLUGINHOST_VIDEO_H

#include "host.h"

typedef struct {
   uint8_t *px;      // RGBA, top row first, no gaps
   uint32_t w, h;
   size_t   cap;
} Picture;

// { "sources": [{ "id", "name", "kind" }], "ndi": bool, "spout": bool }
// Once, before anything else here.
void video_start(void);

void video_list_json(Buf *b);

// A receiver for one source. NULL, with a sentence in why, when it is not there.
typedef struct Video Video;
Video *video_open(const char *id, char *why, size_t cap);
// The newest picture, at most max_w wide. 1: got one, 0: nothing new yet, -1: it is gone.
int  video_next(Video *v, Picture *out, uint32_t max_w);
void video_close(Video *v);

#endif
