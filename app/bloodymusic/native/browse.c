#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE
#endif

#include <stdint.h>
#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <shobjidl_core.h>
#include <stdlib.h>
#else
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#include <limits.h>
#endif

extern char **environ;

static void *wait_for_child(void *arg) {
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
    SetCurrentProcessExplicitAppUserModelID(L"com.vkpdeveloper.bloodymusic");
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
    if (pthread_create(&waiter, NULL, wait_for_child, (void *)(intptr_t)pid) == 0)
        pthread_detach(waiter);
    else
        wait_for_child((void *)(intptr_t)pid);
    return 1;
#endif
}

uint64_t bm_website(const uint8_t *value, uint64_t value_len) {
    const char origin[] = "https://music.youtube.com/";
    if (!value || value_len < sizeof(origin) - 1 || value_len > 4096 ||
        memcmp(value, origin, sizeof(origin) - 1)) return 0;
    for (uint64_t i = sizeof(origin) - 1; i < value_len; ++i) {
        uint8_t c = value[i];
        if (c <= 32 || c >= 127 || c == '\\' || c == '#' || c == '"') return 0;
    }
    char url[4097];
    memcpy(url, value, value_len);
    url[value_len] = 0;
    return open_target(url);
}

static int valid_pair(const uint8_t *pair, uint64_t len) {
    if (!pair || len < 66 || len > 70 || pair[len - 65] != '.') return 0;
    for (uint64_t i = 0; i < len; ++i) {
        if (pair[i] >= '0' && pair[i] <= '9') continue;
        if (i == len - 65 || (i > len - 65 && pair[i] >= 'a' && pair[i] <= 'f')) continue;
        return 0;
    }
    return 1;
}

#ifdef _WIN32
static int spawn_node(const wchar_t *program, STARTUPINFOEXW *startup) {
    wchar_t command[] = L"node service/server.mjs";
    PROCESS_INFORMATION process;
    if (!CreateProcessW(program, command, NULL, NULL, TRUE,
                        CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
                        NULL, NULL, &startup->StartupInfo, &process)) return 0;
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return 1;
}

static int start_node(HANDLE input) {
    SECURITY_ATTRIBUTES security = {sizeof(security), NULL, TRUE};
    HANDLE output = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                &security, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (output == INVALID_HANDLE_VALUE) return 0;

    // Limit inheritance to stdio so Node cannot keep the native sync socket alive.
    HANDLE handles[] = {input, output};
    STARTUPINFOEXW startup = {0};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = input;
    startup.StartupInfo.hStdOutput = startup.StartupInfo.hStdError = output;
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(NULL, 1, 0, &size);
    startup.lpAttributeList = malloc(size);
    int started = 0;
    if (startup.lpAttributeList && InitializeProcThreadAttributeList(startup.lpAttributeList, 1, 0, &size)) {
        if (UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                                      handles, sizeof(handles), NULL, NULL)) {
            started = spawn_node(L".\\service\\node.exe", &startup);
            if (!started) {
                wchar_t program[32768];
                const wchar_t *path = _wgetenv(L"PATH");
                DWORD n = path && *path ? SearchPathW(path, L"node.exe", NULL, 32768, program, NULL) : 0;
                if (n && n < 32768) started = spawn_node(program, &startup);
            }
        }
        DeleteProcThreadAttributeList(startup.lpAttributeList);
    }
    free(startup.lpAttributeList);
    CloseHandle(output);
    return started;
}
#else
static int start_node(int input) {
    posix_spawn_file_actions_t actions;
    if (posix_spawn_file_actions_init(&actions) != 0) return 0;
    int err = posix_spawn_file_actions_adddup2(&actions, input, STDIN_FILENO);
    if (!err && input != STDIN_FILENO) err = posix_spawn_file_actions_addclose(&actions, input);
#ifdef __GLIBC__
#if __GLIBC_PREREQ(2, 34)
    if (!err) err = posix_spawn_file_actions_addclosefrom_np(&actions, 3);
#endif
#endif
    posix_spawnattr_t *attrs = NULL;
#ifdef __APPLE__
    posix_spawnattr_t attr;
    if (!err) err = posix_spawnattr_init(&attr);
    if (!err) {
        attrs = &attr;
        err = posix_spawnattr_setflags(attrs, POSIX_SPAWN_CLOEXEC_DEFAULT);
    }
#endif
    pid_t pid;
    if (!err) {
        char *args[] = {"node", "service/server.mjs", NULL};
        err = posix_spawn(&pid, "./service/node", &actions, attrs, args, environ);
        if (err) err = posix_spawnp(&pid, "node", &actions, attrs, args, environ);
#ifdef __APPLE__
        if (err) err = posix_spawn(&pid, "/opt/homebrew/bin/node", &actions, attrs, args, environ);
        if (err) err = posix_spawn(&pid, "/usr/local/bin/node", &actions, attrs, args, environ);
#endif
    }
    if (attrs) posix_spawnattr_destroy(attrs);
    posix_spawn_file_actions_destroy(&actions);
    if (err) return 0;

    pthread_t waiter;
    if (pthread_create(&waiter, NULL, wait_for_child, (void *)(intptr_t)pid) != 0) {
        kill(pid, SIGKILL);
        wait_for_child((void *)(intptr_t)pid);
        return 0;
    }
    pthread_detach(waiter);
    return 1;
}
#endif

uint64_t bm_service(const uint8_t *pair, uint64_t len, uint64_t mode) {
    if (mode > 1 || !valid_pair(pair, len)) return 0;
    // The whole line fits in an empty pipe. Close the writer before spawn for immediate EOF.
    uint8_t line[72];
    line[0] = (uint8_t)('0' + mode);
    memcpy(line + 1, pair, len);
    ++len;
    line[len++] = '\n';
#ifdef _WIN32
    HANDLE input, writer;
    if (!CreatePipe(&input, &writer, NULL, sizeof(line))) return 0;
    DWORD written;
    int ok = WriteFile(writer, line, (DWORD)len, &written, NULL) && written == len;
    CloseHandle(writer);
    ok = ok && SetHandleInformation(input, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) && start_node(input);
    CloseHandle(input);
#else
    int pipefd[2];
#ifdef __linux__
    if (pipe2(pipefd, O_CLOEXEC) != 0) return 0;
#else
    if (pipe(pipefd) != 0) return 0;
    if (fcntl(pipefd[0], F_SETFD, FD_CLOEXEC) || fcntl(pipefd[1], F_SETFD, FD_CLOEXEC)) {
        close(pipefd[0]);
        close(pipefd[1]);
        return 0;
    }
#endif
    ssize_t written;
    do {
        written = write(pipefd[1], line, len);
    } while (written < 0 && errno == EINTR);
    close(pipefd[1]);
    int ok = written == (ssize_t)len && start_node(pipefd[0]);
    close(pipefd[0]);
#endif
    return ok;
}
