// What the system asks of every app. look.m does the same for the Mac.
#if !defined(_WIN32) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE
#endif
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

// 1 for a light system theme, plus 2 to reduce motion.
uint64_t bm_look(void) {
    DWORD light = 0, size = sizeof(light);
    RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        L"AppsUseLightTheme", RRF_RT_REG_DWORD, NULL, &light, &size);
    BOOL motion = TRUE;
    SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &motion, 0);
    return (light ? 1 : 0) | (motion ? 0 : 2);
}
#else
static int setting(const char *key, const char *value) {
    char command[128], answer[64] = "";
    snprintf(command, sizeof(command), "gsettings get org.gnome.desktop.interface %s 2>/dev/null", key);
    FILE *out = popen(command, "re");
    if (!out) return 0;
    if (!fgets(answer, sizeof(answer), out)) answer[0] = 0;
    pclose(out);
    return strstr(answer, value) != NULL;
}

// Asking takes a moment here, so it happens once.
uint64_t bm_look(void) {
    static int known = -1;
    if (known < 0) {
        int light = setting("color-scheme", "default") || setting("color-scheme", "prefer-light");
        known = (light ? 1 : 0) | (setting("enable-animations", "false") ? 2 : 0);
    }
    return (uint64_t)known;
}
#endif

// Non-Metal hosts draw the moving name through their regular text renderer.
void bm_display_font(const uint8_t *path, uint64_t length) {}
uint64_t bm_letter(const uint8_t *bytes, uint64_t len, uint64_t em, uint64_t w, uint8_t *out, uint64_t capacity) { return 0; }
