#include <stdint.h>
#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#else
#include <errno.h>
#include <pthread.h>
#include <spawn.h>
#include <sys/wait.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#include <limits.h>
#include <unistd.h>
#endif

extern char **environ;

static void *wait_for_browser(void *arg) {
    while (waitpid((pid_t)(intptr_t)arg, NULL, 0) < 0 && errno == EINTR) {}
    return NULL;
}
#endif

// Development launches keep their working directory. Packaged apps find their own assets.
void bm_prepare(void) {
#ifdef __APPLE__
    char path[PATH_MAX];
    uint32_t size = sizeof(path);
    if (_NSGetExecutablePath(path, &size) != 0) return;
    char *suffix = strstr(path, ".app/Contents/MacOS/");
    if (!suffix) return;
    strcpy(suffix, ".app/Contents/Resources");
    if (chdir(path) != 0) return;
#elif defined(_WIN32)
    wchar_t path[32768];
    DWORD n = GetModuleFileNameW(NULL, path, 32768);
    if (!n || n >= 32768) return;
    wchar_t *slash = wcsrchr(path, L'\\');
    if (slash && !_wcsicmp(slash + 1, L"Bloody Music.exe")) {
        *slash = 0;
        SetCurrentDirectoryW(path);
    }
#endif
}

static uint64_t open_target(char *url) {
#ifdef _WIN32
    return (intptr_t)ShellExecuteA(NULL, "open", url, NULL, NULL, SW_SHOWNORMAL) > 32;
#else
#ifdef __APPLE__
    char *program = "/usr/bin/open";
#else
    char *program = "xdg-open";
#endif
    char *args[] = {program, url, NULL};
    pid_t pid;
    if (posix_spawnp(&pid, program, NULL, NULL, args, environ) != 0) return 0;
    pthread_t waiter;
    if (pthread_create(&waiter, NULL, wait_for_browser, (void *)(intptr_t)pid) == 0)
        pthread_detach(waiter);
    else
        wait_for_browser((void *)(intptr_t)pid);
    return 1;
#endif
}

uint64_t bm_folder(void) {
    return open_target("./extension");
}

static int action_is(const uint8_t *action, uint64_t len, const char *name) {
    return len == strlen(name) && memcmp(action, name, len) == 0;
}

uint64_t bm_website(const uint8_t *action, uint64_t action_len, const uint8_t *value, uint64_t value_len) {
    if (!action) return 0;
    if (action_is(action, action_len, "signin"))
        return open_target("https://accounts.google.com/ServiceLogin?service=youtube&continue="
                           "https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue"
                           "%26app%3Ddesktop%26next%3Dhttps%253A%252F%252Fmusic.youtube.com%252F");
    if (action_is(action, action_len, "library")) return open_target("https://music.youtube.com/library");
    if (action_is(action, action_len, "show")) return open_target("https://music.youtube.com/");
    if (!value || !value_len || value_len > 4096) return 0;

    char url[4097];
    if (action_is(action, action_len, "open")) {
        // Include the trailing slash so userinfo, ports and lookalike hosts cannot match.
        const char origin[] = "https://music.youtube.com/";
        if (value_len < sizeof(origin) - 1 || memcmp(value, origin, sizeof(origin) - 1)) return 0;
        for (uint64_t i = sizeof(origin) - 1; i < value_len; ++i) {
            uint8_t c = value[i];
            if (c <= 32 || c >= 127 || c == '\\' || c == '#' || c == '"') return 0;
        }
        memcpy(url, value, value_len);
        url[value_len] = 0;
    } else if (action_is(action, action_len, "search")) {
        const char prefix[] = "https://music.youtube.com/search?q=";
        const char hex[] = "0123456789ABCDEF";
        size_t n = sizeof(prefix) - 1;
        memcpy(url, prefix, n);
        for (uint64_t i = 0; i < value_len; ++i) {
            uint8_t c = value[i];
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~') {
                if (n + 1 >= sizeof(url)) return 0;
                url[n++] = (char)c;
            } else {
                if (n + 3 >= sizeof(url)) return 0;
                url[n++] = '%';
                url[n++] = hex[c >> 4];
                url[n++] = hex[c & 15];
            }
        }
        url[n] = 0;
    } else {
        return 0;
    }
    return open_target(url);
}

// Accept only the generated pairing string. No browser data enters a shell command.
uint64_t bm_browse(const uint8_t *pair, uint64_t len) {
    const char prefix[] = "https://music.youtube.com/#bloodymusic=";
    if (len < 66 || len > 70 || pair[len - 65] != '.') return 0;
    for (uint64_t i = 0; i < len; ++i) {
        if (pair[i] >= '0' && pair[i] <= '9') continue;
        if (i == len - 65 || (i > len - 65 && pair[i] >= 'a' && pair[i] <= 'f')) continue;
        return 0;
    }
    char url[sizeof(prefix) + 70] = {0};
    memcpy(url, prefix, sizeof(prefix) - 1);
    memcpy(url + sizeof(prefix) - 1, pair, len);
    return open_target(url);
}
