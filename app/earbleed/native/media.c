#include "media.h"

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
static SRWLOCK mutex = SRWLOCK_INIT;
#define lock() AcquireSRWLockExclusive(&mutex)
#define unlock() ReleaseSRWLockExclusive(&mutex)
#else
#include <pthread.h>
static pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
#define lock() pthread_mutex_lock(&mutex)
#define unlock() pthread_mutex_unlock(&mutex)
#endif

static Media *pending;
static uint64_t track, art;
static struct { unsigned action; uint64_t value; } commands[32];
static unsigned head, used;

bool bm_media_command(unsigned action, uint64_t value) {
    lock();
    bool accept = track && used < 32;
    if (accept) {
        unsigned slot = (head + used++) % 32;
        commands[slot].action = action;
        commands[slot].value = value;
    }
    unlock();
    return accept;
}

uint64_t bm_media_poll(uint64_t *value, uint64_t count) {
    unsigned action = 0;
    lock();
    if (used && count) {
        *value = commands[head].value;
        action = commands[head].action;
        head = (head + 1) % 32;
        used--;
    }
    unlock();
    return action;
}

static void copy_text(char *out, const uint8_t *bytes, size_t size) {
    // D-Bus strings cannot contain an embedded NUL.
    for (size_t i = 0; i < size; ++i) out[i] = bytes[i] ? (char)bytes[i] : ' ';
    out[size] = 0;
}

void bm_media_publish(const uint64_t *f, uint64_t count, const uint8_t *title, uint64_t title_len,
    const uint8_t *artist, uint64_t artist_len, const uint8_t *album, uint64_t album_len,
    const uint8_t *cover, uint64_t size) {
    if (count != 10 || title_len > 1024 || artist_len > 2048 || album_len > 1024 || size > 120 * 1024) return;
    Media *info = malloc(sizeof *info + size);
    if (!info) return;
    *info = (Media){ .track = f[0], .status = f[1], .position = f[2], .duration = f[3], .volume = f[4],
        .shuffle = f[5], .repeat = f[6], .art = f[7], .seek = f[8], .can_next = f[9], .size = size };
    copy_text(info->title, title, title_len);
    copy_text(info->artist, artist, artist_len);
    copy_text(info->album, album, album_len);
    if (size) memcpy(info->cover, cover, size);

#ifdef __APPLE__
    bm_menu_now(info);
#endif
    lock();
    if (!info->track) used = 0;
    if (pending && pending->track == info->track && pending->seek) info->seek = 1;
    track = info->track;
    art = info->art;
    Media *old = pending;
    pending = info;
    unlock();
    free(old);
    bm_media_wake();
}

Media *bm_media_take(void) {
    lock();
    Media *info = pending;
    pending = NULL;
    unlock();
    return info;
}

bool bm_media_current(const Media *info) {
    lock();
    bool current = info->track == track && info->art == art;
    unlock();
    return current;
}

void bm_media_reset(void) {
    lock();
    free(pending);
    pending = NULL;
    track = art = used = 0;
    unlock();
}

#ifndef __APPLE__
uint64_t bm_menu_poll(uint8_t *out, uint64_t cap) { return 0; }
void bm_menu_rows(const uint8_t *json, uint64_t length) {}
void bm_menu_status(uint64_t flags, uint64_t position, const uint8_t *error, uint64_t length) {}
uint64_t bm_menu_background(void) { return 0; }
#endif
