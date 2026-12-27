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
