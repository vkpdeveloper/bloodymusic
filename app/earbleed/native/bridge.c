#if defined(__linux__) && !defined(_DEFAULT_SOURCE)
#define _DEFAULT_SOURCE
#endif

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <bcrypt.h>
#include <process.h>

typedef SOCKET Socket;
typedef int SocketSize;
typedef SRWLOCK Mutex;
#define MUTEX_INIT SRWLOCK_INIT
#define lock AcquireSRWLockExclusive
#define unlock ReleaseSRWLockExclusive
#define header_cmp _stricmp
#define close_socket closesocket
#define poll_socket WSAPoll
#define SHUT_WR SD_SEND
#define SEND_FLAGS 0
static HANDLE worker;

static uint64_t now_ms(void) { return GetTickCount64(); }

static bool configure(Socket fd) {
    u_long on = 1;
    return ioctlsocket(fd, (long)FIONBIO, &on) == 0;
}

static bool retry_io(void) {
    int err = WSAGetLastError();
    return err == WSAEWOULDBLOCK || err == WSAEINTR;
}
#else
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <strings.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

typedef int Socket;
typedef size_t SocketSize;
typedef pthread_mutex_t Mutex;
#define MUTEX_INIT PTHREAD_MUTEX_INITIALIZER
#define lock pthread_mutex_lock
#define unlock pthread_mutex_unlock
#define header_cmp strcasecmp
#define INVALID_SOCKET (-1)
#define close_socket close
#define poll_socket poll
#ifdef __APPLE__
#define SEND_FLAGS 0
#else
#define SEND_FLAGS MSG_NOSIGNAL
#endif
static pthread_t worker;

static uint64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000 + (uint64_t)ts.tv_nsec / 1000000;
}

static bool configure(Socket fd) {
#ifdef __APPLE__
    int on = 1;
    if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on)) != 0) return false;
#endif
    return fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 && fcntl(fd, F_SETFL, O_NONBLOCK) == 0;
}

static bool retry_io(void) {
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR;
}
#endif

enum { MAX_BODY = 512 * 1024, MAX_HEADERS = 16 * 1024, QUEUE_SIZE = 16, HOLD_MS = 1000 };

typedef struct {
    size_t len;
    char bytes[];
} Message;

// Only the worker touches connected sockets. Never hold the mailbox lock during I/O or join.
static Mutex lifecycle = MUTEX_INIT;
static Mutex mailbox = MUTEX_INIT;
static bool running;
static Socket listener;
static char host[32], token[64];
static uint64_t session;
static Message *latest, *commands[QUEUE_SIZE];
static size_t head, count;

static void wipe(void *p, size_t len) {
    volatile unsigned char *bytes = p;
    while (len--) *bytes++ = 0;
}

static void discard(Message *m) {
    if (!m) return;
    wipe(m->bytes, m->len);
    free(m);
}

static Message *message(size_t len) {
    Message *m = malloc(sizeof(*m) + len + 1);
    if (m) {
        m->len = len;
        m->bytes[len] = '\0';
    }
    return m;
}

static bool make_token(void) {
    uint8_t random[sizeof(token) / 2];
#ifdef _WIN32
    if (BCryptGenRandom(NULL, random, sizeof(random), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
        return false;
#elif defined(__APPLE__)
    arc4random_buf(random, sizeof(random));
#else
    if (getentropy(random, sizeof(random)) != 0) return false;
#endif
    const char hex[] = "0123456789abcdef";
    for (size_t i = 0; i < sizeof(random); ++i) {
        token[2 * i] = hex[random[i] >> 4];
        token[2 * i + 1] = hex[random[i] & 15];
    }
    wipe(random, sizeof(random));
    return true;
}

static bool authorized(const char *value) {
    const char prefix[] = "Bearer ";
    if (strncmp(value, prefix, sizeof(prefix) - 1)) return false;
    value += sizeof(prefix) - 1;
    if (strlen(value) != sizeof(token)) return false;
    volatile unsigned diff = 0;
    for (size_t i = 0; i < sizeof(token); ++i)
        diff |= (unsigned char)value[i] ^ (unsigned char)token[i];
    return diff == 0;
}

static bool active(void) {
    lock(&mailbox);
    bool on = running;
    unlock(&mailbox);
    return on;
}

// A short poll interval bounds shutdown even when a peer trickles data or stops reading.
static bool ready(Socket fd, short events, uint64_t deadline) {
    struct pollfd p = {fd, events, 0};
    while (active()) {
        int timeout = 50;
        if (deadline) {
            uint64_t now = now_ms();
            if (now >= deadline) return false;
            if (deadline - now < 50) timeout = (int)(deadline - now);
        }
        int n = poll_socket(&p, 1, timeout);
        if (n > 0) return (p.revents & events) != 0;
        if (n < 0 && !retry_io()) return false;
    }
    return false;
}

static int receive(Socket fd, char *out, int cap, uint64_t deadline) {
    while (ready(fd, POLLRDNORM, deadline)) {
        int n = (int)recv(fd, out, (SocketSize)cap, 0);
        if (n >= 0 || !retry_io()) return n;
    }
    return -1;
}

static bool write_all(Socket fd, const char *data, int len, uint64_t deadline) {
    while (len > 0 && ready(fd, POLLWRNORM, deadline)) {
        int n = (int)send(fd, data, (SocketSize)len, SEND_FLAGS);
        if (n < 0 && retry_io()) continue;
        if (n <= 0) return false;
        data += n;
        len -= n;
    }
    return len == 0;
}

static void reply(Socket fd, const char *status, const Message *command, bool unread) {
    const char *body = command ? command->bytes : "{\"action\":\"\",\"value\":\"\"}";
    if (status[0] != '2') body = "{}";
    int len = command ? (int)command->len : (int)strlen(body);
    char headers[256];
    int n = snprintf(headers, sizeof(headers),
        "HTTP/1.1 %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\n"
        "Cache-Control: no-store\r\nX-Unread: %d\r\nConnection: close\r\n\r\n", status, len, unread);
    uint64_t deadline = now_ms() + 1000;
    if (write_all(fd, headers, n, deadline)) write_all(fd, body, len, deadline);
}

static const char *parse_headers(char *s, size_t *length) {
    const char *bad = "400 Bad Request";
    const char *denied = "403 Forbidden";
    const char line[] = "POST /sync HTTP/1.1\r\n";
    if (strncmp(s, line, sizeof(line) - 1) != 0) return bad;
    s += sizeof(line) - 1;
    bool have_host = false, have_auth = false, have_length = false;
    while (*s) {
        char *end = strstr(s, "\r\n");
        if (!end) return bad;
        *end = 0;
        char *colon = strchr(s, ':');
        if (!colon || colon == s) return bad;
        *colon = 0;
        if (s[strspn(s, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&'*+-.^_`|~")])
            return bad;
        char *value = colon + 1;
        for (unsigned char *p = (unsigned char *)value; *p; ++p)
            if ((*p < 32 && *p != '\t') || *p == 127) return bad;
        value += strspn(value, " \t");
        char *tail = end;
        while (tail > value && (tail[-1] == ' ' || tail[-1] == '\t')) *--tail = 0;
        if (header_cmp(s, "Host") == 0) {
            if (have_host || strcmp(value, host)) return denied;
            have_host = true;
        } else if (header_cmp(s, "Authorization") == 0) {
            if (have_auth || !authorized(value)) return denied;
            have_auth = true;
        } else if (header_cmp(s, "Origin") == 0) {
            return denied; // Only the local helper makes requests, never a web page.
        } else if (header_cmp(s, "Content-Length") == 0) {
            if (have_length || !*value) return bad;
            have_length = true;
            size_t n = 0;
            while (*value) {
                if (*value < '0' || *value > '9') return bad;
                n = n * 10 + (size_t)(*value++ - '0');
                if (n > MAX_BODY) return "413 Content Too Large";
            }
            if (!n) return bad;
            *length = n;
        } else if (header_cmp(s, "Transfer-Encoding") == 0) {
            return bad;
        } else if (header_cmp(s, "Expect") == 0) {
            return "417 Expectation Failed";
        }
        s = end + 2;
    }
    if (!have_host || !have_auth) return denied;
    if (!have_length) return "411 Length Required";
    return NULL;
}

static const char *read_request(Socket fd, char *buf, Message **body) {
    uint64_t deadline = now_ms() + 2000;
    size_t used = 0, offset = 0;
    for (;;) {
        if (used == MAX_HEADERS) return "431 Request Header Fields Too Large";
        int n = receive(fd, buf + used, MAX_HEADERS - (int)used, deadline);
        if (n <= 0) return n == 0 ? "400 Bad Request" : "408 Request Timeout";
        used += (size_t)n;
        while (offset + 4 <= used && memcmp(buf + offset, "\r\n\r\n", 4)) ++offset;
        if (offset + 4 <= used) break;
    }
    if (memchr(buf, 0, offset)) return "400 Bad Request";
    buf[offset + 2] = 0;
    size_t len = 0;
    const char *error = parse_headers(buf, &len);
    if (error) return error;
    offset += 4;
    size_t got = used - offset;
    if (got > len) return "400 Bad Request";
    *body = message(len);
    if (!*body) return "503 Service Unavailable";
    memcpy((*body)->bytes, buf + offset, got);
    while (got < len) {
        int n = receive(fd, (*body)->bytes + got, (int)(len - got), deadline);
        if (n <= 0) return n == 0 ? "400 Bad Request" : "408 Request Timeout";
        got += (size_t)n;
    }
    return NULL;
}

// Check JSON syntax before publishing a snapshot or consuming a command.
// Messages have a trailing NUL and embedded NULs are rejected.
static const char *json_space(const char *s) {
    return s + strspn(s, " \t\n\r");
}

static const char *json_string(const char *s) {
    if (*s++ != '"') return NULL;
    while (*s != '"') {
        unsigned char c = (unsigned char)*s++;
        if (c < 32) return NULL;
        if (c == '\\') {
            if (*s == 'u') {
                ++s;
                for (int i = 0; i < 4; ++i)
                    if (!*s || !strchr("0123456789abcdefABCDEF", *s++)) return NULL;
            } else if (!*s || !strchr("\"\\/bfnrt", *s++)) return NULL;
        } else if (c >= 0x80) {
            if (c < 0xc2 || c > 0xf4) return NULL;
            unsigned char next = (unsigned char)*s;
            if ((c == 0xe0 && next < 0xa0) || (c == 0xed && next >= 0xa0) ||
                (c == 0xf0 && next < 0x90) || (c == 0xf4 && next >= 0x90)) return NULL;
            int n = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
            while (n--) if (((unsigned char)*s++ & 0xc0) != 0x80) return NULL;
        }
    }
    return s + 1;
}

static const char *json_value(const char *s, int depth) {
    if (depth > 64) return NULL;
    s = json_space(s);
    if (*s == '"') return json_string(s);
    if (*s == '{' || *s == '[') {
        char end = *s == '{' ? '}' : ']';
        s = json_space(s + 1);
        if (*s == end) return s + 1;
        for (;;) {
            if (end == '}') {
                s = json_string(s);
                if (!s) return NULL;
                s = json_space(s);
                if (*s != ':') return NULL;
                ++s;
            }
            s = json_value(s, depth + 1);
            if (!s) return NULL;
            s = json_space(s);
            if (*s == end) return s + 1;
            if (*s != ',') return NULL;
            s = json_space(s + 1);
        }
    }
    if (!strncmp(s, "true", 4) || !strncmp(s, "null", 4)) return s + 4;
    if (!strncmp(s, "false", 5)) return s + 5;
    const char digits[] = "0123456789";
    if (*s == '-') ++s;
    if (*s < '0' || *s > '9') return NULL;
    s += *s == '0' ? 1 : strspn(s, digits);
    if (*s == '.') {
        ++s;
        if (*s < '0' || *s > '9') return NULL;
        s += strspn(s, digits);
    }
    if (*s == 'e' || *s == 'E') {
        ++s;
        if (*s == '+' || *s == '-') ++s;
        if (*s < '0' || *s > '9') return NULL;
        s += strspn(s, digits);
    }
    return s;
}

static bool valid_json(const Message *m) {
    if (memchr(m->bytes, 0, m->len)) return false;
    const char *end = json_value(m->bytes, 0);
    return end && !*json_space(end);
}

// A poll waits here until there is something to say: a command, the app reading the last
// frame, shutdown, or another client. A frame is answered at once.
static Message *next_command(bool polling, bool *unread) {
    uint64_t deadline = now_ms() + HOLD_MS;
    struct pollfd p = {listener, POLLRDNORM, 0};
    bool was_unread = false;
    for (bool first = true;; first = false) {
        Message *command = NULL;
        lock(&mailbox);
        bool on = running;
        if (polling) *unread = latest != NULL;
        if (count) {
            command = commands[head];
            commands[head] = NULL;
            head = (head + 1) % QUEUE_SIZE;
            --count;
        }
        unlock(&mailbox);
        if (first) was_unread = *unread;
        if (command || !polling || !on || (was_unread && !*unread) || now_ms() >= deadline ||
            poll_socket(&p, 1, 10) != 0) return command;
    }
}

static void sync_client(Socket fd) {
    char buf[MAX_HEADERS];
    Message *body = NULL;
    const char *error = read_request(fd, buf, &body);
    wipe(buf, sizeof(buf));
    if (!error && !valid_json(body)) error = "400 Bad Request";
    if (error) {
        discard(body);
        reply(fd, error, NULL, false);
        return;
    }

    // An empty object only polls for commands. Keep the last unread frame.
    bool polling = body->len == 2 && !memcmp(body->bytes, "{}", 2);
    bool unread = true;
    Message *command = next_command(polling, &unread);
    reply(fd, "200 OK", command, unread);
    discard(command);
    if (polling) {
        discard(body);
        return;
    }

    // A consumer can disconnect as soon as it sees this update. Finish the reply first.
    lock(&mailbox);
    Message *previous = latest;
    latest = body;
    unlock(&mailbox);
    discard(previous);
}

#ifdef _WIN32
static unsigned __stdcall serve(void *unused) {
#else
static void *serve(void *unused) {
#endif
    (void)unused;
    while (ready(listener, POLLRDNORM, 0)) {
        Socket fd = accept(listener, NULL, NULL);
        if (fd == INVALID_SOCKET) {
            // A client can reset between poll and accept.
#ifdef _WIN32
            if (WSAGetLastError() == WSAECONNRESET) continue;
#else
            if (errno == ECONNABORTED) continue;
#endif
            if (retry_io()) continue;
            break;
        }
        if (configure(fd)) {
            sync_client(fd);
            // Send FIN before close, including when an early error left unread input.
            shutdown(fd, SHUT_WR);
        }
        close_socket(fd);
    }
    return 0;
}

uint64_t bm_start(uint8_t *out, uint64_t cap) {
    if (!out || !cap) return 0;
    lock(&lifecycle);
    if (running) {
        unlock(&lifecycle);
        return 0;
    }
#ifdef _WIN32
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        unlock(&lifecycle);
        return 0;
    }
    int addr_len = sizeof(struct sockaddr_in);
#else
    socklen_t addr_len = sizeof(struct sockaddr_in);
#endif
    struct sockaddr_in addr = {0};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    listener = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (listener == INVALID_SOCKET || !configure(listener)) goto fail;
#ifdef _WIN32
    BOOL exclusive = TRUE;
    if (setsockopt(listener, SOL_SOCKET, SO_EXCLUSIVEADDRUSE,
                   (const char *)&exclusive, sizeof(exclusive)) != 0) goto fail;
#endif
    if (bind(listener, (struct sockaddr *)&addr, sizeof(addr)) != 0 ||
        getsockname(listener, (struct sockaddr *)&addr, &addr_len) != 0 ||
        listen(listener, 8) != 0 || !make_token()) goto fail;

    snprintf(host, sizeof(host), "127.0.0.1:%u", (unsigned)ntohs(addr.sin_port));
    const char *port = strchr(host, ':') + 1;
    size_t port_len = strlen(port);
    size_t len = port_len + 1 + sizeof(token);
    if (cap < len) goto fail;

    lock(&mailbox);
#ifdef _WIN32
    worker = (HANDLE)_beginthreadex(NULL, 0, serve, NULL, 0, NULL);
    running = worker != NULL;
#else
    running = pthread_create(&worker, NULL, serve, NULL) == 0;
#endif
    if (running) ++session;
    unlock(&mailbox);
    if (!running) goto fail;
    memcpy(out, port, port_len);
    out[port_len] = '.';
    memcpy(out + port_len + 1, token, sizeof(token));
    unlock(&lifecycle);
    return len;

fail:
    if (listener != INVALID_SOCKET) close_socket(listener);
    wipe(token, sizeof(token));
#ifdef _WIN32
    WSACleanup();
#endif
    unlock(&lifecycle);
    return 0;
}

uint64_t bm_read(uint8_t *out, uint64_t cap) {
    if (!out) return 0;
    lock(&mailbox);
    Message *m = NULL;
    if (running && latest && latest->len <= cap) {
        m = latest;
        latest = NULL;
    }
    unlock(&mailbox);
    if (!m) return 0;
    size_t len = m->len;
    memcpy(out, m->bytes, len);
    discard(m);
    return len;
}

uint64_t bm_send(const uint8_t *json, uint64_t len) {
    if (!json || !len || len > MAX_BODY) return 0;
    // Validation runs outside the lock. Never enqueue into a later pairing.
    lock(&mailbox);
    uint64_t current = session;
    bool available = running && count < QUEUE_SIZE;
    unlock(&mailbox);
    if (!available) return 0;
    Message *m = message((size_t)len);
    if (!m) return 0;
    memcpy(m->bytes, json, m->len);
    if (valid_json(m)) {
        lock(&mailbox);
        if (running && session == current && count < QUEUE_SIZE) {
            commands[(head + count) % QUEUE_SIZE] = m;
            ++count;
            unlock(&mailbox);
            return 1;
        }
        unlock(&mailbox);
    }
    discard(m);
    return 0;
}

void bm_stop(void) {
    lock(&lifecycle);
    lock(&mailbox);
    bool join = running;
    running = false;
    unlock(&mailbox);
    if (join) {
#ifdef _WIN32
        WaitForSingleObject(worker, INFINITE);
        CloseHandle(worker);
#else
        pthread_join(worker, NULL);
#endif
        close_socket(listener);
#ifdef _WIN32
        WSACleanup();
#endif
        wipe(token, sizeof(token));
        discard(latest);
        latest = NULL;
        for (size_t i = 0; i < QUEUE_SIZE; ++i) {
            discard(commands[i]);
            commands[i] = NULL;
        }
        head = count = 0;
    }
    unlock(&lifecycle);
}
