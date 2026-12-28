#import <AppKit/AppKit.h>
#import <MediaPlayer/MediaPlayer.h>
#import <ImageIO/ImageIO.h>
#include <math.h>
#include "media.h"

// Serialize MediaPlayer work away from the window and AVPlayer. Do not register
// for remote events until the first song, and give them up on sign-out.
static dispatch_queue_t worker;
static NSMutableArray<void (^)(void)> *removals;
static MPMediaItemArtwork *artwork;
static uint64_t coverSerial;

static MPRemoteCommandHandlerStatus remote(unsigned action, MPRemoteCommandEvent *event) {
    uint64_t value = 0;
    if (action == BM_SEEK) {
        double seconds = ((MPChangePlaybackPositionCommandEvent *)event).positionTime;
        if (!isfinite(seconds) || seconds < 0 || seconds > 604800) return MPRemoteCommandHandlerStatusCommandFailed;
        value = llround(seconds * 1000);
    } else if (action == BM_SHUFFLE) {
        value = ((MPChangeShuffleModeCommandEvent *)event).shuffleType != MPShuffleTypeOff;
    } else if (action == BM_REPEAT) {
        MPRepeatType mode = ((MPChangeRepeatModeCommandEvent *)event).repeatType;
        value = mode == MPRepeatTypeOne ? BM_ONE : mode == MPRepeatTypeAll ? BM_ALL : BM_OFF;
    }
    return bm_media_command(action, value) ? MPRemoteCommandHandlerStatusSuccess : MPRemoteCommandHandlerStatusCommandFailed;
}

static void listenFor(MPRemoteCommand *command, unsigned action) {
    id token = [command addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        return remote(action, event);
    }];
    command.enabled = YES;
    [removals addObject:^{ [command removeTarget:token]; command.enabled = NO; }];
}

static void clear(void) {
    if (!removals) return;
    MPNowPlayingInfoCenter *center = MPNowPlayingInfoCenter.defaultCenter;
    center.playbackState = MPNowPlayingPlaybackStateStopped;
    center.nowPlayingInfo = nil;
    for (void (^remove)(void) in removals) remove();
    removals = nil;
    artwork = nil;
    coverSerial = 0;
}

static MPMediaItemArtwork *decode(const Media *info) {
    NSData *data = [NSData dataWithBytes:info->cover length:info->size];
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
    if (!source) return nil;
    NSDictionary *options = @{
        (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @640,
        (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES,
    };
    CGImageRef pixels = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
    CFRelease(source);
    if (!pixels) return nil;
    NSImage *image = [[NSImage alloc] initWithCGImage:pixels size:NSZeroSize];
    CGImageRelease(pixels);
    uint64_t serial = info->art;
    dispatch_async(dispatch_get_main_queue(), ^{ bm_menu_cover(serial, image); });
    return [[MPMediaItemArtwork alloc] initWithBoundsSize:image.size requestHandler:^NSImage *(CGSize size) {
        return image;
    }];
}

static NSMutableDictionary *metadata(const Media *info) {
    NSMutableDictionary *now = [@{
        MPMediaItemPropertyTitle: @(info->title),
        MPMediaItemPropertyArtist: @(info->artist),
        MPNowPlayingInfoPropertyExternalContentIdentifier: @(info->track).stringValue,
        MPNowPlayingInfoPropertyMediaType: @(MPNowPlayingInfoMediaTypeAudio),
        MPNowPlayingInfoPropertyElapsedPlaybackTime: @(info->position / 1000.0),
        MPNowPlayingInfoPropertyPlaybackRate: @(info->status == BM_PLAYING ? 1.0 : 0.0),
        MPNowPlayingInfoPropertyDefaultPlaybackRate: @1.0,
    } mutableCopy];
    if (*info->album) now[MPMediaItemPropertyAlbumTitle] = @(info->album);
    if (info->duration) now[MPMediaItemPropertyPlaybackDuration] = @(info->duration / 1000.0);
    return now;
}

static void publish(const Media *info) {
    if (!info->track) { clear(); return; }
    MPRemoteCommandCenter *commands = MPRemoteCommandCenter.sharedCommandCenter;
    if (!removals) {
        removals = [NSMutableArray array];
        listenFor(commands.playCommand, BM_PLAY);
        listenFor(commands.pauseCommand, BM_PAUSE);
        listenFor(commands.togglePlayPauseCommand, BM_TOGGLE);
        listenFor(commands.stopCommand, BM_STOP);
        listenFor(commands.nextTrackCommand, BM_NEXT);
        listenFor(commands.previousTrackCommand, BM_PREVIOUS);
        listenFor(commands.changePlaybackPositionCommand, BM_SEEK);
        listenFor(commands.changeShuffleModeCommand, BM_SHUFFLE);
        listenFor(commands.changeRepeatModeCommand, BM_REPEAT);
    }
    commands.nextTrackCommand.enabled = info->can_next;
    commands.changeShuffleModeCommand.currentShuffleType = info->shuffle ? MPShuffleTypeItems : MPShuffleTypeOff;
    commands.changeRepeatModeCommand.currentRepeatType = info->repeat == BM_ONE ? MPRepeatTypeOne :
        info->repeat == BM_ALL ? MPRepeatTypeAll : MPRepeatTypeOff;
    MPNowPlayingInfoCenter *center = MPNowPlayingInfoCenter.defaultCenter;
    NSMutableDictionary *now = metadata(info);
    if (coverSerial != info->art) artwork = nil;
    if (artwork) now[MPMediaItemPropertyArtwork] = artwork;
    center.nowPlayingInfo = now;
    // macOS cannot infer this from an audio session. Announce playback after
    // the metadata and command targets are in place, including on resume.
    // A loading song counts as playing, at rate 0, so the button offers pause.
    center.playbackState = info->status == BM_PLAYING || info->status == BM_BUFFERING ? MPNowPlayingPlaybackStatePlaying :
        info->status == BM_STOPPED ? MPNowPlayingPlaybackStateStopped : MPNowPlayingPlaybackStatePaused;
    if (coverSerial == info->art) return;
    coverSerial = info->art;
    if (!info->size) return;
    artwork = decode(info);
    if (!artwork) {
        uint64_t serial = info->art;
        dispatch_async(dispatch_get_main_queue(), ^{ bm_menu_cover(serial, nil); });
    }
    if (artwork && bm_media_current(info)) {
        now[MPMediaItemPropertyArtwork] = artwork;
        center.nowPlayingInfo = now;
    }
}

void bm_media_start(uint64_t host) {
    bm_menu_start();
    bm_update_start();
    worker = dispatch_queue_create("com.vkpdeveloper.earbleed.media", DISPATCH_QUEUE_SERIAL);
}

void bm_media_wake(void) {
    dispatch_async(worker, ^{
        @autoreleasepool {
            Media *info = bm_media_take();
            if (info) publish(info);
            free(info);
        }
    });
}

void bm_media_end(void) {
    bm_menu_end();
    bm_media_reset();
    dispatch_sync(worker, ^{ @autoreleasepool { clear(); } });
    worker = nil;
}
