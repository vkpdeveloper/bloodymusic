// A private session connection, owned entirely by the worker. No D-Bus headers
// or link-time library required. The iterator is opaque storage from libdbus-1.
#define _GNU_SOURCE
#include "media.h"
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <poll.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <sys/eventfd.h>
#include <time.h>
#include <unistd.h>

typedef struct DBusMessage Msg;
typedef struct DBusConnection Bus;
typedef struct { void *p[2]; int i[10]; void *pad[2]; } Iter;
static struct {
    int (*threads_init_default)(void);
    Bus *(*bus_get_private)(int, void *);
    int (*bus_request_name)(Bus *, const char *, unsigned, void *);
    void (*connection_set_exit_on_disconnect)(Bus *, int);
    int (*connection_get_unix_fd)(Bus *, int *);
    int (*connection_read_write)(Bus *, int);
    Msg *(*connection_pop_message)(Bus *);
    int (*connection_send)(Bus *, Msg *, uint32_t *);
    void (*connection_flush)(Bus *);
    void (*connection_close)(Bus *);
    void (*connection_unref)(Bus *);
    int (*message_get_type)(Msg *);
    const char *(*message_get_path)(Msg *);
    const char *(*message_get_interface)(Msg *);
    const char *(*message_get_member)(Msg *);
    const char *(*message_get_signature)(Msg *);
    Msg *(*message_new_method_return)(Msg *);
    Msg *(*message_new_error)(Msg *, const char *, const char *);
    Msg *(*message_new_signal)(const char *, const char *, const char *);
    void (*message_unref)(Msg *);
    int (*message_iter_init)(Msg *, Iter *);
    void (*message_iter_init_append)(Msg *, Iter *);
    void (*message_iter_get_basic)(Iter *, void *);
    int (*message_iter_get_arg_type)(Iter *);
    int (*message_iter_next)(Iter *);
    void (*message_iter_recurse)(Iter *, Iter *);
    int (*message_iter_append_basic)(Iter *, int, const void *);
    int (*message_iter_open_container)(Iter *, int, const char *, Iter *);
    int (*message_iter_close_container)(Iter *, Iter *);
} db;

static bool load(void) {
    void *lib = dlopen("libdbus-1.so.3", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return false;
    static const char *names[] = {
        "threads_init_default", "bus_get_private", "bus_request_name", "connection_set_exit_on_disconnect",
        "connection_get_unix_fd", "connection_read_write", "connection_pop_message", "connection_send",
        "connection_flush", "connection_close", "connection_unref", "message_get_type", "message_get_path",
        "message_get_interface", "message_get_member", "message_get_signature", "message_new_method_return",
        "message_new_error", "message_new_signal", "message_unref", "message_iter_init", "message_iter_init_append",
        "message_iter_get_basic", "message_iter_get_arg_type", "message_iter_next", "message_iter_recurse",
        "message_iter_append_basic", "message_iter_open_container", "message_iter_close_container"
    };
    void *symbols[sizeof names / sizeof *names];
    static_assert(sizeof symbols == sizeof db);
    for (size_t i = 0; i < sizeof names / sizeof *names; i++) {
        char name[80];
        snprintf(name, sizeof name, "dbus_%s", names[i]);
        if (!(symbols[i] = dlsym(lib, name))) return false;
    }
    memcpy(&db, symbols, sizeof db);
    return db.threads_init_default();
}

#define PATH "/org/mpris/MediaPlayer2"
#define ROOT "org.mpris.MediaPlayer2"
#define PLAYER ROOT ".Player"
#define PROPS "org.freedesktop.DBus.Properties"
#define INTRO "org.freedesktop.DBus.Introspectable"
#define ERROR "org.freedesktop.DBus.Error."
#define ROOT_FIELDS(X) X(CanQuit,b,read) X(CanRaise,b,read) X(HasTrackList,b,read) X(Identity,s,read) \
    X(DesktopEntry,s,read) X(SupportedUriSchemes,as,read) X(SupportedMimeTypes,as,read)
#define PLAYER_FIELDS(X) X(PlaybackStatus,s,read) X(LoopStatus,s,readwrite) X(Rate,d,readwrite) \
    X(Shuffle,b,readwrite) X(Metadata,a{sv},read) X(Volume,d,readwrite) X(Position,x,read) \
    X(MinimumRate,d,read) X(MaximumRate,d,read) X(CanGoNext,b,read) X(CanGoPrevious,b,read) \
    X(CanPlay,b,read) X(CanPause,b,read) X(CanSeek,b,read) X(CanControl,b,read)
#define PROPERTY(name,type,access) "<property name='" #name "' type='" #type "' access='" #access "'/>"
#define IN(t) "<arg type='" t "' direction='in'/>"
#define OUT(t) "<arg type='" t "' direction='out'/>"
static const char xml[] =
    "<node><interface name='" INTRO "'><method name='Introspect'>" OUT("s") "</method></interface>"
    "<interface name='" PROPS "'><method name='Get'>" IN("s") IN("s") OUT("v") "</method>"
    "<method name='GetAll'>" IN("s") OUT("a{sv}") "</method>"
    "<method name='Set'>" IN("s") IN("s") IN("v") "</method>"
    "<signal name='PropertiesChanged'>" OUT("s") OUT("a{sv}") OUT("as") "</signal></interface>"
    "<interface name='" ROOT "'><method name='Raise'/><method name='Quit'/>" ROOT_FIELDS(PROPERTY) "</interface>"
    "<interface name='" PLAYER "'><method name='Next'/><method name='Previous'/><method name='Pause'/>"
    "<method name='PlayPause'/><method name='Stop'/><method name='Play'/>"
    "<method name='Seek'>" IN("x") "</method><method name='SetPosition'>" IN("o") IN("x") "</method>"
    "<method name='OpenUri'>" IN("s") "</method><signal name='Seeked'>" OUT("x") "</signal>"
    PLAYER_FIELDS(PROPERTY) "</interface></node>";

#define NAME(name,type,access) name,
enum { ROOT_FIELDS(NAME) PLAYER_FIELDS(NAME) Count };
#define FIELD(name,type,access) { #name, #type },
static const struct { const char *name, *type; } fields[] = { ROOT_FIELDS(FIELD) PLAYER_FIELDS(FIELD) };
static const char *loops[] = {"None", "Track", "Playlist"};
// A loading song counts as playing, so the button offers pause. Its position stands still.
static const char *statuses[] = {"Stopped", "Playing", "Paused", "Playing"};
static Bus *bus;
static Media empty, *now = &empty;
static int64_t since, start;
static char track_id[80], uri[96];

static int64_t micros(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000000 + t.tv_nsec / 1000;
}

static int64_t position(void) {
    int64_t pos = start, end = now->duration * 1000;
    if (now->status == BM_PLAYING) pos += micros() - since;
    return end && pos > end ? end : pos;
}

static void send_message(Msg *msg) {
    if (!msg) return;
    db.connection_send(bus, msg, NULL);
    db.message_unref(msg);
}

static void string(Iter *it, const char *value) { db.message_iter_append_basic(it, 's', &value); }

static void entry(Iter *map, const char *key, const char *type, const void *data) {
    Iter pair, value, array;
    db.message_iter_open_container(map, 'e', NULL, &pair);
    string(&pair, key);
    db.message_iter_open_container(&pair, 'v', type, &value);
    if (*type == 'a') {
        db.message_iter_open_container(&value, 'a', "s", &array);
        string(&array, data);
        db.message_iter_close_container(&value, &array);
    } else if (*type == 'x') db.message_iter_append_basic(&value, 'x', data);
    else db.message_iter_append_basic(&value, *type, &data);
    db.message_iter_close_container(&pair, &value);
    db.message_iter_close_container(map, &pair);
}

static void property(Iter *out, int index) {
    Iter value, array;
    db.message_iter_open_container(out, 'v', fields[index].type, &value);
    switch (index) {
        case Identity: string(&value, "Bloody Music"); break;
        case DesktopEntry: string(&value, "bloody-music"); break;
        case SupportedUriSchemes: case SupportedMimeTypes:
            db.message_iter_open_container(&value, 'a', "s", &array);
            db.message_iter_close_container(&value, &array);
            break;
        case Metadata:
            db.message_iter_open_container(&value, 'a', "{sv}", &array);
            if (now->track) {
                entry(&array, "mpris:trackid", "o", track_id);
                if (now->duration) entry(&array, "mpris:length", "x", &(int64_t){now->duration * 1000});
                if (*uri) entry(&array, "mpris:artUrl", "s", uri);
                entry(&array, "xesam:title", "s", now->title);
                if (*now->artist) entry(&array, "xesam:artist", "as", now->artist);
                if (*now->album) entry(&array, "xesam:album", "s", now->album);
            }
            db.message_iter_close_container(&value, &array);
            break;
        case PlaybackStatus: string(&value, statuses[now->status]); break;
        case LoopStatus: string(&value, loops[now->repeat]); break;
        case Position: db.message_iter_append_basic(&value, 'x', &(int64_t){position()}); break;
        case Volume: db.message_iter_append_basic(&value, 'd', &(double){now->volume / 100.0}); break;
        case Rate: case MinimumRate: case MaximumRate:
            db.message_iter_append_basic(&value, 'd', &(double){1}); break;
        default: {
            int flag = index == CanControl || (index == Shuffle && now->shuffle) ||
                (index == CanGoNext && now->can_next) || (index >= CanGoPrevious && index <= CanSeek && now->track);
            db.message_iter_append_basic(&value, 'b', &flag);
        }
    }
    db.message_iter_close_container(out, &value);
}

static void properties(Iter *out, unsigned mask) {
    Iter array, pair;
    db.message_iter_open_container(out, 'a', "{sv}", &array);
    for (int i = 0; i < Count; ++i) {
        if (!(mask & (1u << i))) continue;
        db.message_iter_open_container(&array, 'e', NULL, &pair);
        string(&pair, fields[i].name);
        property(&pair, i);
        db.message_iter_close_container(&array, &pair);
    }
    db.message_iter_close_container(out, &array);
}

static void cover(void) {
    if (*uri) unlink(uri + 7);
    *uri = 0;
    if (!now->size) return;
    // Each URI identifies one immutable image, readable only by this user.
    char path[] = "/tmp/bloodymusic-XXXXXX";
    int fd = mkostemp(path, O_CLOEXEC);
    if (fd < 0) return;
    ssize_t n = write(fd, now->cover, now->size);
    close(fd);
    if (n == (ssize_t)now->size && bm_media_current(now)) snprintf(uri, sizeof uri, "file://%s", path);
    else unlink(path);
}

static void changed(Media *next) {
    Media *old = now;
    now = next;
    // A volume or cover update can carry a slightly older time sample. Keep
    // the running clock anchored until the player actually moves or stops.
    if (old->track != now->track || now->seek || old->status != now->status) {
        since = micros();
        start = now->position * 1000;
    }
    unsigned mask = 0;
    if (strcmp(statuses[old->status], statuses[now->status])) mask |= 1u << PlaybackStatus;
    if (old->shuffle != now->shuffle) mask |= 1u << Shuffle;
    if (old->repeat != now->repeat) mask |= 1u << LoopStatus;
    if (old->volume != now->volume) mask |= 1u << Volume;
    if (old->can_next != now->can_next) mask |= 1u << CanGoNext;
    if (!!old->track != !!now->track)
        for (int i = CanGoPrevious; i <= CanSeek; ++i) mask |= 1u << i;
    if (old->track != now->track || old->art != now->art || old->duration != now->duration ||
        strcmp(old->title, now->title) || strcmp(old->artist, now->artist) || strcmp(old->album, now->album))
        mask |= 1u << Metadata;
    snprintf(track_id, sizeof track_id, PATH "/track/%llu", (unsigned long long)now->track);
    if (old->art != now->art || (old->track != now->track && now->size && !*uri)) cover();
    if (old != &empty) free(old);
    Iter args, invalidated;
    if (mask) {
        Msg *msg = db.message_new_signal(PATH, PROPS, "PropertiesChanged");
        db.message_iter_init_append(msg, &args);
        string(&args, PLAYER);
        properties(&args, mask);
        db.message_iter_open_container(&args, 'a', "s", &invalidated);
        db.message_iter_close_container(&args, &invalidated);
        send_message(msg);
    }
    if (now->seek) {
        Msg *msg = db.message_new_signal(PATH, PLAYER, "Seeked");
        db.message_iter_init_append(msg, &args);
        db.message_iter_append_basic(&args, 'x', &(int64_t){now->position * 1000});
        send_message(msg);
    }
}

static const char *set_property(int index, Iter *in) {
    Iter value;
    db.message_iter_recurse(in, &value);
    if (index != Rate && index != Volume && index != Shuffle && index != LoopStatus) return ERROR "PropertyReadOnly";
    if (db.message_iter_get_arg_type(&value) != *fields[index].type) return ERROR "InvalidArgs";
    if (index == Shuffle) {
        int enabled;
        db.message_iter_get_basic(&value, &enabled);
        bm_media_command(BM_SHUFFLE, enabled);
    } else if (index == LoopStatus) {
        const char *mode;
        db.message_iter_get_basic(&value, &mode);
        for (unsigned i = 0; i < 3; ++i) {
            if (strcmp(mode, loops[i])) continue;
            bm_media_command(BM_REPEAT, i);
            return NULL;
        }
        return ERROR "InvalidArgs";
    } else {
        double n;
        db.message_iter_get_basic(&value, &n);
        if (!isfinite(n)) return ERROR "InvalidArgs";
        if (index == Rate) {
            if (n == 0) bm_media_command(BM_PAUSE, 0);
            else if (n != 1) return ERROR "InvalidArgs";
        } else bm_media_command(BM_VOLUME, lround(fmax(0, fmin(1, n)) * 100));
    }
    return NULL;
}

static const char *request(Msg *msg, Iter *out) {
    const char *iface = db.message_get_interface(msg), *name = db.message_get_member(msg);
    const char *sig = db.message_get_signature(msg);
    if (strcmp(db.message_get_path(msg), PATH)) return ERROR "UnknownObject";
    if (!iface) return ERROR "UnknownInterface";
    if (!strcmp(iface, INTRO) && !strcmp(name, "Introspect")) {
        if (*sig) return ERROR "InvalidArgs";
        string(out, xml);
        return NULL;
    }
    Iter in;
    db.message_iter_init(msg, &in);
    if (!strcmp(iface, PROPS)) {
        bool all = !strcmp(name, "GetAll"), set = !strcmp(name, "Set");
        if (!all && !set && strcmp(name, "Get")) return ERROR "UnknownMethod";
        if (strcmp(sig, all ? "s" : set ? "ssv" : "ss")) return ERROR "InvalidArgs";
        const char *target, *key;
        db.message_iter_get_basic(&in, &target);
        bool root = !strcmp(target, ROOT);
        if (!root && strcmp(target, PLAYER)) return ERROR "UnknownInterface";
        int first = root ? 0 : PlaybackStatus, end = root ? PlaybackStatus : Count;
        if (all) {
            properties(out, (1u << end) - (1u << first));
            return NULL;
        }
        db.message_iter_next(&in);
        db.message_iter_get_basic(&in, &key);
        for (int i = first; i < end; ++i) {
            if (strcmp(fields[i].name, key)) continue;
            if (set) {
                db.message_iter_next(&in);
                return set_property(i, &in);
            }
            property(out, i);
            return NULL;
        }
        return ERROR "UnknownProperty";
    }
    if (!strcmp(iface, ROOT)) return ERROR "NotSupported";
    if (strcmp(iface, PLAYER)) return ERROR "UnknownInterface";
    static const struct { const char *name; unsigned action; } actions[] = {
        {"Play", BM_PLAY}, {"Pause", BM_PAUSE}, {"PlayPause", BM_TOGGLE},
        {"Next", BM_NEXT}, {"Previous", BM_PREVIOUS}, {"Stop", BM_STOP}
    };
    for (size_t i = 0; i < sizeof actions / sizeof *actions; ++i) {
        if (strcmp(name, actions[i].name)) continue;
        if (*sig) return ERROR "InvalidArgs";
        bm_media_command(actions[i].action, 0);
        return NULL;
    }
    if (!strcmp(name, "OpenUri")) return ERROR "NotSupported";
    bool relative = !strcmp(name, "Seek");
    if (!relative && strcmp(name, "SetPosition")) return ERROR "UnknownMethod";
    if (strcmp(sig, relative ? "x" : "ox")) return ERROR "InvalidArgs";
    if (!now->track) return NULL;
    int64_t pos, end = now->duration * 1000;
    if (relative) {
        int64_t delta, at = position();
        db.message_iter_get_basic(&in, &delta);
        if (end && delta > end - at) {
            bm_media_command(BM_NEXT, 0);
            return NULL;
        }
        if (delta > INT64_MAX - at) return ERROR "InvalidArgs";
        pos = delta < -at ? 0 : at + delta;
    } else {
        const char *id;
        db.message_iter_get_basic(&in, &id);
        db.message_iter_next(&in);
        db.message_iter_get_basic(&in, &pos);
        if (strcmp(id, track_id) || pos < 0 || (end && pos > end)) return NULL;
    }
    if (pos <= 604800000000LL) bm_media_command(BM_SEEK, pos / 1000);
    return NULL;
}

static pthread_t worker;
static int wake = -1;
static atomic_bool closing;

static void *run(void *unused) {
    (void)unused;
    if (!load() || !(bus = db.bus_get_private(0, NULL))) return NULL;
    db.connection_set_exit_on_disconnect(bus, 0);
    struct pollfd fds[] = {{wake, POLLIN, 0}, {-1, POLLIN, 0}};
    // DBUS_NAME_FLAG_DO_NOT_QUEUE, DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER.
    if (db.bus_request_name(bus, ROOT ".bloodymusic", 4, NULL) != 1 ||
        !db.connection_get_unix_fd(bus, &fds[1].fd)) goto done;
    while (!closing && db.connection_read_write(bus, 0)) {
        eventfd_t n;
        if (eventfd_read(wake, &n) == 0) {
            Media *info = bm_media_take();
            if (info) changed(info);
        }
        Msg *msg;
        while (!closing && (msg = db.connection_pop_message(bus))) {
            if (db.message_get_type(msg) == 1) {
                Msg *reply = db.message_new_method_return(msg);
                Iter out;
                db.message_iter_init_append(reply, &out);
                const char *error = request(msg, &out);
                if (error) {
                    db.message_unref(reply);
                    reply = db.message_new_error(msg, error, error);
                }
                send_message(reply);
            }
            db.message_unref(msg);
        }
        db.connection_flush(bus);
        if (poll(fds, 2, -1) < 0 && errno != EINTR) break;
    }
done:
    if (*uri) unlink(uri + 7);
    *uri = 0;
    if (now != &empty) free(now);
    now = &empty;
    db.connection_close(bus);
    db.connection_unref(bus);
    return NULL;
}

void bm_media_start(uint64_t host) {
    (void)host;
    if (!getenv("DBUS_SESSION_BUS_ADDRESS") && !getenv("XDG_RUNTIME_DIR")) return;
    closing = false;
    wake = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    if (wake >= 0 && pthread_create(&worker, NULL, run, NULL)) {
        close(wake);
        wake = -1;
    }
}

void bm_media_wake(void) {
    if (wake >= 0) eventfd_write(wake, 1);
}

void bm_media_end(void) {
    if (wake >= 0) {
        closing = true;
        bm_media_wake();
        pthread_join(worker, NULL);
        close(wake);
        wake = -1;
    }
    bm_media_reset();
}
