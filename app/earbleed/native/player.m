// Plays the helper's loopback audio with AVPlayer. player.c does the same for Linux and Windows.
// Every call belongs on the main thread, where the window host also runs the main queue.
#import <AVFoundation/AVFoundation.h>
#include <math.h>
#include <stdint.h>
#include <string.h>

enum { PAUSE, PLAY, SEEK, VOLUME, CLOSE };

typedef struct {
    double position, duration;
    BOOL playing, ended, buffering;
    const char *error;
} Status;

// A song in its own player, `address` being what bm_play will ask for.
typedef struct {
    AVPlayer *player;
    NSString *address;
} Spare;

static AVPlayer *player;
// Loaded ahead, so that they start at once: the next song and the one the listener points at.
static Spare spares[2];
static float volume = 1;
static Status last;
static BOOL wanted, ended, broken;
static uint64_t seeking;
static double target;

// Creating the player loads AVFoundation, which the first song should not wait for.
uint64_t bm_player_warm(void) {
    if (!NSThread.isMainThread) return 0;
    if (player) return 1;
    @autoreleasepool {
        player = [[AVPlayer alloc] init];
        for (int i = 0; i < 2; ++i) spares[i].player = [[AVPlayer alloc] init];
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        [center addObserverForName:AVPlayerItemDidPlayToEndTimeNotification object:nil
                             queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
            if (note.object == player.currentItem) ended = YES;
        }];
        [center addObserverForName:AVPlayerItemFailedToPlayToEndTimeNotification object:nil
                             queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
            if (note.object == player.currentItem) broken = YES;
        }];
    }
    return 1;
}

static void seek_to(double seconds) {
    uint64_t request = ++seeking;
    target = seconds;
    ended = NO;
    [player seekToTime:CMTimeMakeWithSeconds(seconds, 1000) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero
        completionHandler:^(BOOL finished) {
            (void)finished;
            dispatch_async(dispatch_get_main_queue(), ^{ if (request == seeking) seeking = 0; });
        }];
}

static NSString *text(const uint8_t *address, uint64_t len) {
    if (!address || len > 512) return nil;
    NSString *text = [[NSString alloc] initWithBytes:address length:len encoding:NSASCIIStringEncoding];
    return [text hasSuffix:@".m4a"] ? text : nil;
}

// The helper also lists each song as an HLS playlist, which AVPlayer starts much sooner.
// The early one waits until the helper has prepared the song, and never hurries it.
static AVPlayerItem *open_item(NSString *address, BOOL early) {
    NSURL *url = [NSURL URLWithString:[[address substringToIndex:address.length - 4] stringByAppendingString:@".m3u8"]];
    if (![url.scheme isEqual:@"http"] || ![url.host isEqual:@"127.0.0.1"] || url.user) return nil;
    if (early) url = [[url.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"early"] URLByAppendingPathComponent:url.lastPathComponent];
    return [AVPlayerItem playerItemWithURL:url];
}

static void empty(Spare *spare) {
    [spare->player pause];
    [spare->player replaceCurrentItemWithPlayerItem:nil];
    spare->address = nil;
}

// Loads the start of a song without playing it, in place of the one in this slot: 0 next, 1 pointed at.
uint64_t bm_load(uint64_t slot, const uint8_t *address, uint64_t len) {
    if (slot > 1 || !bm_player_warm()) return 0;
    @autoreleasepool {
        Spare *spare = &spares[slot];
        empty(spare);
        spare->address = text(address, len);
        AVPlayerItem *item = spare->address ? open_item(spare->address, YES) : nil;
        if (!item) return 0;
        // Its first ten seconds are enough to start.
        item.preferredForwardBufferDuration = 1;
        spare->player.automaticallyWaitsToMinimizeStalling = NO;
        [spare->player replaceCurrentItemWithPlayerItem:item];
    }
    return 1;
}

// Starts a song from the helper. Returns 0 if the address is not on this computer.
uint64_t bm_play(const uint8_t *address, uint64_t len, uint64_t start_ms) {
    if (!bm_player_warm()) return 0;
    @autoreleasepool {
        NSString *song = text(address, len);
        if (!song) return 0;
        Spare *spare = [spares[0].address isEqual:song] ? &spares[0] : &spares[1];
        AVPlayerItem *item = spare->player.currentItem;
        if (![spare->address isEqual:song] || item.status != AVPlayerItemStatusReadyToPlay) {
            item = open_item(song, NO);
            if (!item) return 0;
            empty(spare);
            [spare->player replaceCurrentItemWithPlayerItem:item];
        }
        item.preferredForwardBufferDuration = 0;
        AVPlayer *old = player;
        player = spare->player;
        *spare = (Spare){old, nil};
        ended = broken = NO;
        seeking = 0;
        wanted = YES;
        last = (Status){.duration = -1};
        // Pausing the old song would hold up the new one by some 30 ms. Silence it, and pause it once
        // the new one plays, unless its player has another song by then.
        AVPlayerItem *finished = old.currentItem;
        old.volume = 0;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            if (old == player || old.currentItem != finished) return;
            [old pause];
            [old replaceCurrentItemWithPlayerItem:nil];
        });
        player.volume = volume;
        // Start on the first audio that arrives. bm_player_poll turns buffering back on.
        player.automaticallyWaitsToMinimizeStalling = NO;
        if (start_ms) seek_to(start_ms / 1000.0);
        [player playImmediatelyAtRate:1];
    }
    return 1;
}

// 0 pause, 1 play, 2 seek to value in ms, 3 set volume from 0 to 100, 4 close.
uint64_t bm_control(uint64_t action, uint64_t value) {
    if (action > CLOSE || !bm_player_warm()) return 0;
    @autoreleasepool {
        if (action == VOLUME) {
            // YouTube Music's own volume curve.
            volume = value ? fmin(1, (exp2(0.03917 * value + 2.82823) - 7.13431) / 100) : 0;
            player.volume = volume;
        } else if (action == SEEK) {
            seek_to(value / 1000.0);
        } else {
            wanted = action == PLAY;
            if (wanted) [player playImmediatelyAtRate:1];
            else [player pause];
            if (action == CLOSE) {
                [player replaceCurrentItemWithPlayerItem:nil];
                for (int i = 0; i < 2; ++i) empty(&spares[i]);
            }
        }
    }
    return 1;
}

static double seconds(CMTime time) {
    return CMTIME_IS_NUMERIC(time) ? fmax(0, CMTimeGetSeconds(time)) : 0;
}

// Writes the latest status as JSON and returns its length, or 0 if nothing changed.
uint64_t bm_player_poll(uint8_t *out, uint64_t cap) {
    if (!NSThread.isMainThread || !out || !player.currentItem) return 0;
    @autoreleasepool {
        AVPlayerItem *item = player.currentItem;
        broken = broken || item.status == AVPlayerItemStatusFailed;
        if (wanted && !ended && !broken) {
            // Once enough is loaded, let AVPlayer wait out any stall. Before that a stall pauses it.
            if (item.playbackLikelyToKeepUp) player.automaticallyWaitsToMinimizeStalling = YES;
            if (player.timeControlStatus == AVPlayerTimeControlStatusPaused && !item.playbackBufferEmpty)
                [player playImmediatelyAtRate:1];
        }
        Status now = {
            .position = seeking ? target : seconds(player.currentTime),
            .duration = seconds(item.duration),
            .playing = wanted && !ended && !broken,
            .buffering = wanted && !ended && !broken && !seeking &&
                (item.status != AVPlayerItemStatusReadyToPlay || player.timeControlStatus != AVPlayerTimeControlStatusPlaying),
            .ended = ended,
            .error = broken ? "Could not play this song." : "",
        };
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
}
