// Plays the helper's loopback audio with libmpv on Linux and Windows. player.m documents these calls.
// libmpv is loaded on first use, so the app still opens without it.
#include <locale.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#ifdef _WIN32
#include <windows.h>
#else
#include <dlfcn.h>
#endif

enum { PAUSE, PLAY, SEEK, VOLUME, CLOSE };

// From mpv/client.h, whose ABI is stable within version 2.
enum { EVENT_NONE = 0, EVENT_START_FILE = 6, EVENT_END_FILE = 7, END_EOF = 0, END_ERROR = 4 };
enum { FORMAT_FLAG = 3, FORMAT_INT64 = 4, FORMAT_DOUBLE = 5 };
typedef struct { int event_id, error; uint64_t reply; void *data; } Event;
typedef struct { int64_t entry; } StartFile;
typedef struct { int reason, error; int64_t entry; } EndFile;

static struct {
    void *(*create)(void);
    int (*set_option_string)(void *, const char *, const char *);
    int (*initialize)(void *);
    int (*command)(void *, const char **);
    int (*get_property)(void *, const char *, int, void *);
    int (*set_property)(void *, const char *, int, void *);
    int (*set_property_string)(void *, const char *, const char *);
    Event *(*wait_event)(void *, double);
    void (*terminate_destroy)(void *);
} mpv;

typedef struct {
    double position, duration;
    int playing, ended, buffering;
    const char *error;
} Status;

static void *player;
static int tried, opened, started, wanted;
static int64_t entry;
static Status now, last;

static void *library(void) {
#ifdef _WIN32
    wchar_t path[MAX_PATH];
    DWORD n = GetModuleFileNameW(NULL, path, MAX_PATH);
    wchar_t *name = n && n < MAX_PATH ? wcsrchr(path, L'\\') : NULL;
    if (!name || name + 14 > path + MAX_PATH) return NULL;
    wcscpy(name + 1, L"libmpv-2.dll");
    return (void *)LoadLibraryExW(path, NULL, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
#else
    return dlopen("libmpv.so.2", RTLD_NOW | RTLD_LOCAL);
#endif
}

static int load(void) {
    void *lib = library();
    if (!lib) return 0;
    static const char *const names[] = {
        "mpv_create", "mpv_set_option_string", "mpv_initialize", "mpv_command", "mpv_get_property",
        "mpv_set_property", "mpv_set_property_string", "mpv_wait_event", "mpv_terminate_destroy",
    };
    void *found[sizeof names / sizeof *names];
    static_assert(sizeof found == sizeof mpv);
    for (size_t i = 0; i < sizeof names / sizeof *names; ++i) {
#ifdef _WIN32
        found[i] = (void *)GetProcAddress((HMODULE)lib, names[i]);
#else
        found[i] = dlsym(lib, names[i]);
#endif
        if (!found[i]) return 0;
    }
    memcpy(&mpv, found, sizeof mpv);
    return 1;
}

uint64_t bm_player_warm(void) {
    if (player || tried) return player != NULL;
    tried = 1;
    if (!load()) return 0;
    setlocale(LC_NUMERIC, "C"); // mpv refuses to start in any other.
    void *handle = mpv.create();
    if (!handle) return 0;
    static const char *const options[][2] = {
        {"terminal", "no"}, {"config", "no"}, {"idle", "yes"}, {"vid", "no"}, {"vo", "null"}, {"audio-display", "no"},
        {"input-default-bindings", "no"}, {"input-vo-keyboard", "no"}, {"load-scripts", "no"}, {"osc", "no"},
        {"ytdl", "no"}, {"cache", "yes"}, {"network-timeout", "20"}, {"demuxer-max-bytes", "32MiB"},
        {"demuxer-max-back-bytes", "8MiB"}, {"audio-client-name", "Bloody Music"},
    };
    // Builds without scripting lack some of these, which is fine.
    for (size_t i = 0; i < sizeof options / sizeof *options; ++i)
        mpv.set_option_string(handle, options[i][0], options[i][1]);
#ifdef BM_TEST_AO
    mpv.set_option_string(handle, "ao", BM_TEST_AO);
#endif
    if (mpv.initialize(handle) < 0) {
        mpv.terminate_destroy(handle);
        return 0;
    }
    player = handle;
    return 1;
}

static int command(const char *a, const char *b, const char *c) {
    return mpv.command(player, (const char *[]){a, b, c, NULL}) >= 0;
}

static int set_paused(int paused) {
    return mpv.set_property(player, "pause", FORMAT_FLAG, &paused) >= 0;
}

uint64_t bm_play(const uint8_t *address, uint64_t len, uint64_t start_ms) {
    char url[513], start[32];
    if (!address || len >= sizeof url) return 0;
    memcpy(url, address, len);
    url[len] = 0;
    unsigned port;
    int host = 0;
    if (strlen(url) != len || sscanf(url, "http://127.0.0.1:%5u/%n", &port, &host) != 1 || !host) return 0;
    opened = wanted = 1;
    started = 0;
    now = (Status){.position = start_ms / 1000.0, .playing = 1, .error = ""};
    last = (Status){.duration = -1};
    if (!bm_player_warm()) {
        now.error = "Install mpv to play music.";
        return 1;
    }
    snprintf(start, sizeof start, "%llu.%03llu", (unsigned long long)start_ms / 1000, (unsigned long long)start_ms % 1000);
    mpv.set_property_string(player, "start", start);
    set_paused(0);
    // The entry number tells a late event of the previous song from this one's.
    entry = -1;
    if (!command("loadfile", url, "replace") || mpv.get_property(player, "playlist/0/id", FORMAT_INT64, &entry) < 0)
        now.error = "Could not play this song.";
    return 1;
}

// mpv opens a song faster than a second one could be kept ready. The helper already has its start.
uint64_t bm_load(uint64_t slot, const uint8_t *address, uint64_t len) {
    (void)slot, (void)address, (void)len;
    return 0;
}

uint64_t bm_control(uint64_t action, uint64_t value) {
    if (action > CLOSE || !bm_player_warm()) return 0;
    if (action == VOLUME) {
        // YouTube Music's own volume curve. mpv cubes its volume.
        double share = value ? fmin(1, (exp2(0.03917 * value + 2.82823) - 7.13431) / 100) : 0;
        double volume = cbrt(share) * 100;
        return mpv.set_property(player, "volume", FORMAT_DOUBLE, &volume) >= 0;
    }
    if (!opened) return 0;
    if (action == CLOSE) {
        opened = wanted = 0;
        return command("stop", NULL, NULL);
    }
    if (action == SEEK) {
        char seconds[32];
        snprintf(seconds, sizeof seconds, "%llu.%03llu", (unsigned long long)value / 1000, (unsigned long long)value % 1000);
        now.position = value / 1000.0;
        // Before the song has loaded there is nothing to seek in. Start it there instead.
        return command("seek", seconds, "absolute+exact") || mpv.set_property_string(player, "start", seconds) >= 0;
    }
    wanted = action == PLAY;
    return set_paused(!wanted);
}

uint64_t bm_player_poll(uint8_t *out, uint64_t cap) {
    if (!out || !opened) return 0;
    now.buffering = !started;
    if (player) {
        for (Event *event; (event = mpv.wait_event(player, 0))->event_id != EVENT_NONE;) {
            // Until this song starts, the properties below still describe the previous one.
            if (event->event_id == EVENT_START_FILE && ((StartFile *)event->data)->entry == entry) started = 1;
            const EndFile *end = event->data;
            if (event->event_id != EVENT_END_FILE || end->entry != entry) continue;
            if (end->reason == END_EOF) {
                now.ended = 1;
                now.position = now.duration;
            } else if (end->reason == END_ERROR) now.error = "Could not play this song.";
        }
        double value;
        int seeking = 0;
        if (started && !now.ended && !*now.error) {
            mpv.get_property(player, "seeking", FORMAT_FLAG, &seeking);
            now.buffering = 0;
            if (!seeking && mpv.get_property(player, "time-pos", FORMAT_DOUBLE, &value) >= 0) {
                now.position = fmax(0, value);
                if (wanted) mpv.get_property(player, "paused-for-cache", FORMAT_FLAG, &now.buffering);
            } else if (!seeking) now.buffering = 1;
            if (mpv.get_property(player, "duration", FORMAT_DOUBLE, &value) >= 0) now.duration = value;
        }
    }
    now.playing = wanted && !now.ended && !*now.error;
    if (fabs(now.position - last.position) < 0.25 && now.duration == last.duration && now.playing == last.playing &&
        now.ended == last.ended && now.buffering == last.buffering && now.error == last.error) return 0;
    int n = snprintf((char *)out, cap,
        "{\"position\":%llu,\"duration\":%llu,\"playing\":%s,\"ended\":%s,\"buffering\":%s,\"error\":\"%s\"}",
        (unsigned long long)(now.position * 1000), (unsigned long long)(now.duration * 1000),
        now.playing ? "true" : "false", now.ended ? "true" : "false", now.buffering ? "true" : "false", now.error);
    if (n < 0 || (uint64_t)n >= cap) return 0;
    last = now;
    return n;
}
