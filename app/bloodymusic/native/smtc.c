// Windows SDK WinRT C interfaces. Keep COM and the in-memory artwork stream
// on one MTA worker. Button callbacks only enqueue commands for the app.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <roapi.h>
#include <windows.media.h>
#include <systemmediatransportcontrolsinterop.h>
#include <shcore.h>
#include <shlwapi.h>
#include "media.h"

#define MEDIA(name) __x_ABI_CWindows_CMedia_C##name
#define STREAM(name) __x_ABI_CWindows_CStorage_CStreams_CI##name
#define HANDLER(name) __FITypedEventHandler_2_Windows__CMedia__CSystemMediaTransportControls_Windows__CMedia__C##name##EventArgs
typedef MEDIA(ISystemMediaTransportControls) Controls;
typedef MEDIA(ISystemMediaTransportControls2) Controls2;
typedef MEDIA(ISystemMediaTransportControlsDisplayUpdater) Display;
typedef MEDIA(ISystemMediaTransportControlsTimelineProperties) Timeline;
typedef __x_ABI_CWindows_CFoundation_CTimeSpan Span;

// IIDs from SystemMediaTransportControlsInterop.h, Windows.Media.h and
// Windows.Storage.Streams.h. The C headers declare but do not define them.
static const IID iid_interop = {0xddb0472d,0xc911,0x4a1f,{0x86,0xd9,0xdc,0x3d,0x71,0xa9,0x5f,0x5a}};
static const IID iid_controls = {0x99fa3ff4,0x1742,0x42a6,{0x90,0x2e,0x08,0x7d,0x41,0xf9,0x65,0xec}};
static const IID iid_controls2 = {0xea98d2f6,0x7f3c,0x4af2,{0xa5,0x86,0x72,0x88,0x98,0x08,0xef,0xb1}};
static const IID iid_music2 = {0x00368462,0x97d3,0x44b9,{0xb0,0x0f,0x00,0x8a,0xfc,0xef,0xaf,0x18}};
static const IID iid_timeline = {0x5125316a,0xc3a2,0x475b,{0x85,0x07,0x93,0x53,0x4d,0xc8,0x8f,0x15}};
static const IID iid_stream = {0x905a0fe1,0xbc53,0x11df,{0x8c,0x49,0x00,0x1e,0x4f,0xc6,0x86,0xda}};
static const IID iid_references = {0x857309dc,0x3fbf,0x4e7d,{0x98,0x6f,0xef,0x3b,0x1a,0x07,0xa9,0x64}};
static const IID iid_button = {0x0557e996,0x7b23,0x5bae,{0xaa,0x81,0xea,0x0d,0x67,0x11,0x43,0xa4}};
static const IID iid_seek = {0x44e34f15,0xbdc0,0x50a7,{0xac,0xe4,0x39,0xe9,0x1f,0xb7,0x53,0xf1}};
static const IID iid_shuffle = {0x17ecea80,0x27e4,0x5dae,{0xab,0xb4,0xc8,0x58,0xad,0x1c,0x53,0x07}};
static const IID iid_repeat = {0xa6214bde,0x02d5,0x55b3,{0xab,0x0d,0xc6,0x03,0x1b,0xe7,0x0d,0xa1}};

static HRESULT button(MEDIA(ISystemMediaTransportControlsButtonPressedEventArgs) *args) {
    enum MEDIA(SystemMediaTransportControlsButton) key;
    HRESULT hr = args->lpVtbl->get_Button(args, &key);
    if (FAILED(hr)) return hr;
    switch (key) {
        case SystemMediaTransportControlsButton_Play: bm_media_command(BM_PLAY, 0); break;
        case SystemMediaTransportControlsButton_Pause: bm_media_command(BM_PAUSE, 0); break;
        case SystemMediaTransportControlsButton_Next: bm_media_command(BM_NEXT, 0); break;
        case SystemMediaTransportControlsButton_Previous: bm_media_command(BM_PREVIOUS, 0); break;
        case SystemMediaTransportControlsButton_Stop: bm_media_command(BM_STOP, 0); break;
        default: break;
    }
    return S_OK;
}

static HRESULT seek(MEDIA(IPlaybackPositionChangeRequestedEventArgs) *args) {
    Span time;
    HRESULT hr = args->lpVtbl->get_RequestedPlaybackPosition(args, &time);
    if (SUCCEEDED(hr) && time.Duration >= 0) bm_media_command(BM_SEEK, time.Duration / 10000);
    return hr;
}

static HRESULT shuffle(MEDIA(IShuffleEnabledChangeRequestedEventArgs) *args) {
    boolean enabled;
    HRESULT hr = args->lpVtbl->get_RequestedShuffleEnabled(args, &enabled);
    if (SUCCEEDED(hr)) bm_media_command(BM_SHUFFLE, enabled);
    return hr;
}

static HRESULT repeat(MEDIA(IAutoRepeatModeChangeRequestedEventArgs) *args) {
    enum MEDIA(MediaPlaybackAutoRepeatMode) mode;
    HRESULT hr = args->lpVtbl->get_RequestedAutoRepeatMode(args, &mode);
    if (SUCCEEDED(hr)) bm_media_command(BM_REPEAT, mode);
    return hr;
}

// These agile delegates have static lifetime. Each vtable has the exact SDK
// callback type, including the event-specific argument interface.
#define VTABLE(event) __FITypedEventHandler_2_Windows__CMedia__CSystemMediaTransportControls_Windows__CMedia__C##event##EventArgsVtbl
#define DELEGATE(fn, event) \
    typedef HANDLER(event) fn##Handler; \
    static HRESULT STDMETHODCALLTYPE fn##Query(fn##Handler *self, REFIID id, void **out) { \
        if (!out) return E_POINTER; \
        *out = NULL; \
        if (!IsEqualIID(id, &iid_##fn) && !IsEqualIID(id, &IID_IUnknown) && !IsEqualIID(id, &IID_IAgileObject)) \
            return E_NOINTERFACE; \
        *out = self; \
        return S_OK; \
    } \
    static ULONG STDMETHODCALLTYPE fn##Ref(fn##Handler *self) { (void)self; return 1; } \
    static HRESULT STDMETHODCALLTYPE fn##Invoke(fn##Handler *self, Controls *sender, MEDIA(I##event##EventArgs) *args) { \
        (void)self; (void)sender; return fn(args); \
    } \
    static fn##Handler fn##Listener = { &(VTABLE(event)){fn##Query, fn##Ref, fn##Ref, fn##Invoke} }

DELEGATE(button, SystemMediaTransportControlsButtonPressed);
DELEGATE(seek, PlaybackPositionChangeRequested);
DELEGATE(repeat, AutoRepeatModeChangeRequested);
DELEGATE(shuffle, ShuffleEnabledChangeRequested);

static HSTRING text(const char *s) {
    WCHAR wide[2049];
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s, -1, wide, 2049);
    HSTRING result = NULL;
    if (n > 1) WindowsCreateString(wide, n - 1, &result);
    return result;
}

static HRESULT factory(const WCHAR *name, REFIID id, void **out) {
    HSTRING type;
    HRESULT hr = WindowsCreateString(name, (UINT32)wcslen(name), &type);
    if (FAILED(hr)) return hr;
    hr = RoGetActivationFactory(type, id, out);
    WindowsDeleteString(type);
    return hr;
}

static STREAM(RandomAccessStreamReference) *thumbnail(const Media *info) {
    if (!info->size) return NULL;
    IStream *bytes = SHCreateMemStream(info->cover, (UINT)info->size);
    if (!bytes) return NULL;
    STREAM(RandomAccessStream) *stream = NULL;
    STREAM(RandomAccessStreamReference) *reference = NULL;
    STREAM(RandomAccessStreamReferenceStatics) *refs = NULL;
    if (SUCCEEDED(CreateRandomAccessStreamOverStream(bytes, BSOS_DEFAULT, &iid_stream, (void **)&stream))) {
        if (SUCCEEDED(factory(RuntimeClass_Windows_Storage_Streams_RandomAccessStreamReference, &iid_references, (void **)&refs))) {
            refs->lpVtbl->CreateFromStream(refs, stream, &reference);
            refs->lpVtbl->Release(refs);
        }
        stream->lpVtbl->Release(stream);
    }
    bytes->lpVtbl->Release(bytes);
    return reference;
}

static void metadata(Display *display, const Media *info) {
    display->lpVtbl->ClearAll(display);
    display->lpVtbl->put_Type(display, MediaPlaybackType_Music);
    MEDIA(IMusicDisplayProperties) *music;
    if (SUCCEEDED(display->lpVtbl->get_MusicProperties(display, &music))) {
        HSTRING title = text(info->title), artist = text(info->artist), album = text(info->album);
        music->lpVtbl->put_Title(music, title);
        music->lpVtbl->put_Artist(music, artist);
        MEDIA(IMusicDisplayProperties2) *more;
        if (SUCCEEDED(music->lpVtbl->QueryInterface(music, &iid_music2, (void **)&more))) {
            more->lpVtbl->put_AlbumTitle(more, album);
            more->lpVtbl->Release(more);
        }
        WindowsDeleteString(title);
        WindowsDeleteString(artist);
        WindowsDeleteString(album);
        music->lpVtbl->Release(music);
    }
    STREAM(RandomAccessStreamReference) *cover = thumbnail(info);
    display->lpVtbl->put_Thumbnail(display, cover);
    if (cover) cover->lpVtbl->Release(cover);
    if (bm_media_current(info)) display->lpVtbl->Update(display);
}

static void timeline(Controls2 *controls, const Media *info) {
    HSTRING name;
    const WCHAR *type = RuntimeClass_Windows_Media_SystemMediaTransportControlsTimelineProperties;
    if (FAILED(WindowsCreateString(type, (UINT32)wcslen(type), &name))) return;
    IInspectable *object;
    if (SUCCEEDED(RoActivateInstance(name, &object))) {
        Timeline *line;
        if (SUCCEEDED(object->lpVtbl->QueryInterface(object, &iid_timeline, (void **)&line))) {
            Span end = {(INT64)info->duration * 10000}, at = {(INT64)info->position * 10000};
            line->lpVtbl->put_StartTime(line, (Span){0});
            line->lpVtbl->put_MinSeekTime(line, (Span){0});
            line->lpVtbl->put_EndTime(line, end);
            line->lpVtbl->put_MaxSeekTime(line, end);
            line->lpVtbl->put_Position(line, at);
            controls->lpVtbl->UpdateTimelineProperties(controls, line);
            line->lpVtbl->Release(line);
        }
        object->lpVtbl->Release(object);
    }
    WindowsDeleteString(name);
}

static HANDLE wake, worker;
static LONG closing;

static void clear(Controls *controls, Display *display) {
    controls->lpVtbl->put_PlaybackStatus(controls, MediaPlaybackStatus_Closed);
    controls->lpVtbl->put_IsEnabled(controls, FALSE);
    display->lpVtbl->ClearAll(display);
    display->lpVtbl->Update(display);
}

static void run(Controls *controls, Display *display) {
    Controls2 *more = NULL;
    EventRegistrationToken keys, jumps, loops, random;
    bool seeking = false, repeating = false, shuffling = false;
    controls->lpVtbl->put_IsEnabled(controls, FALSE);
    controls->lpVtbl->put_IsPlayEnabled(controls, TRUE);
    controls->lpVtbl->put_IsPauseEnabled(controls, TRUE);
    controls->lpVtbl->put_IsStopEnabled(controls, TRUE);
    controls->lpVtbl->put_IsPreviousEnabled(controls, TRUE);
    bool buttons = SUCCEEDED(controls->lpVtbl->add_ButtonPressed(controls, &buttonListener, &keys));
    if (SUCCEEDED(controls->lpVtbl->QueryInterface(controls, &iid_controls2, (void **)&more))) {
        seeking = SUCCEEDED(more->lpVtbl->add_PlaybackPositionChangeRequested(more, &seekListener, &jumps));
        repeating = SUCCEEDED(more->lpVtbl->add_AutoRepeatModeChangeRequested(more, &repeatListener, &loops));
        shuffling = SUCCEEDED(more->lpVtbl->add_ShuffleEnabledChangeRequested(more, &shuffleListener, &random));
        more->lpVtbl->put_PlaybackRate(more, 1);
    }
    Media *old = NULL;
    while (WaitForSingleObject(wake, INFINITE) == WAIT_OBJECT_0 && !InterlockedCompareExchange(&closing, 0, 0)) {
        Media *info = bm_media_take();
        if (!info) continue;
        if (!info->track) {
            clear(controls, display);
        } else {
            bool start = !old || old->track != info->track;
            if (start || old->art != info->art || strcmp(old->title, info->title) ||
                strcmp(old->artist, info->artist) || strcmp(old->album, info->album)) metadata(display, info);
            if (more) {
                if (start || info->seek || old->duration != info->duration || old->status != info->status)
                    timeline(more, info);
                if (start || old->shuffle != info->shuffle) more->lpVtbl->put_ShuffleEnabled(more, info->shuffle);
                if (start || old->repeat != info->repeat) more->lpVtbl->put_AutoRepeatMode(more, info->repeat);
            }
            if (start || old->can_next != info->can_next) controls->lpVtbl->put_IsNextEnabled(controls, info->can_next);
            if (start) controls->lpVtbl->put_IsEnabled(controls, TRUE);
            if (start || old->status != info->status)
                controls->lpVtbl->put_PlaybackStatus(controls, info->status == BM_PLAYING ? MediaPlaybackStatus_Playing :
                    info->status == BM_PAUSED ? MediaPlaybackStatus_Paused :
                    info->status == BM_BUFFERING ? MediaPlaybackStatus_Changing : MediaPlaybackStatus_Stopped);
        }
        free(old);
        old = info;
    }
    free(old);
    clear(controls, display);
    if (buttons) controls->lpVtbl->remove_ButtonPressed(controls, keys);
    if (seeking) more->lpVtbl->remove_PlaybackPositionChangeRequested(more, jumps);
    if (repeating) more->lpVtbl->remove_AutoRepeatModeChangeRequested(more, loops);
    if (shuffling) more->lpVtbl->remove_ShuffleEnabledChangeRequested(more, random);
    if (more) more->lpVtbl->Release(more);
}

static DWORD WINAPI connect_window(void *window) {
    if (FAILED(RoInitialize(RO_INIT_MULTITHREADED))) return 0;
    ISystemMediaTransportControlsInterop *interop;
    if (SUCCEEDED(factory(RuntimeClass_Windows_Media_SystemMediaTransportControls, &iid_interop, (void **)&interop))) {
        Controls *controls;
        if (SUCCEEDED(interop->lpVtbl->GetForWindow(interop, window, &iid_controls, (void **)&controls))) {
            Display *display;
            if (SUCCEEDED(controls->lpVtbl->get_DisplayUpdater(controls, &display))) {
                run(controls, display);
                display->lpVtbl->Release(display);
            }
            controls->lpVtbl->Release(controls);
        }
        interop->lpVtbl->Release(interop);
    }
    RoUninitialize();
    return 0;
}

// Blood's Win32 host owns the HWND. It need not be the foreground window.
extern void *ui_win_hwnd_for_host(uint64_t host);

void bm_media_start(uint64_t host) {
    HWND window = ui_win_hwnd_for_host(host);
    if (!window) return;
    // tools/bundle adds the icon to the executable. A plain build has none and keeps the default.
    HINSTANCE app = GetModuleHandleW(NULL);
    HANDLE big = LoadImageW(app, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), LR_SHARED);
    HANDLE small_icon = LoadImageW(app, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_SHARED);
    if (big) SendMessageW(window, WM_SETICON, ICON_BIG, (LPARAM)big);
    if (small_icon) SendMessageW(window, WM_SETICON, ICON_SMALL, (LPARAM)small_icon);
    closing = 0;
    wake = CreateEventW(NULL, FALSE, FALSE, NULL);
    if (wake) worker = CreateThread(NULL, 0, connect_window, window, 0, NULL);
}

void bm_media_wake(void) {
    if (wake) SetEvent(wake);
}

void bm_media_end(void) {
    if (worker) {
        InterlockedExchange(&closing, 1);
        bm_media_wake();
        WaitForSingleObject(worker, INFINITE);
        CloseHandle(worker);
        worker = NULL;
    }
    if (wake) CloseHandle(wake);
    wake = NULL;
    bm_media_reset();
}
