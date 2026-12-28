#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// Mirrors media.blood. Times here and at the player boundary are milliseconds.
enum { BM_PLAY = 1, BM_PAUSE, BM_TOGGLE, BM_NEXT, BM_PREVIOUS, BM_SEEK, BM_VOLUME, BM_SHUFFLE, BM_REPEAT, BM_STOP };
enum { BM_STOPPED, BM_PLAYING, BM_PAUSED, BM_BUFFERING };
enum { BM_OFF, BM_ONE, BM_ALL };

typedef struct {
    uint64_t track, status, position, duration, volume, shuffle, repeat, art, seek, can_next;
    char title[1025], artist[2049], album[1025];
    size_t size;
    uint8_t cover[];
} Media;

void bm_media_start(uint64_t host);
void bm_media_publish(const uint64_t *fields, uint64_t count, const uint8_t *title, uint64_t title_len,
    const uint8_t *artist, uint64_t artist_len, const uint8_t *album, uint64_t album_len,
    const uint8_t *cover, uint64_t size);
uint64_t bm_media_poll(uint64_t *value, uint64_t count);
void bm_media_end(void);

// The platform worker takes ownership of each snapshot. No OS calls under the lock.
void bm_media_wake(void);
Media *bm_media_take(void);
bool bm_media_current(const Media *info);
bool bm_media_command(unsigned action, uint64_t value);
void bm_media_reset(void);

#ifdef __APPLE__
void bm_menu_start(void);
void bm_menu_now(const Media *info);
void bm_menu_end(void);
void bm_update_start(void);
#ifdef __OBJC__
@class NSImage;
void bm_menu_cover(uint64_t serial, NSImage *image);
#endif
#endif
