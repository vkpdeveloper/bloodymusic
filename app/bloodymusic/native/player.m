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

static AVPlayer *player;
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

// Starts a song from the helper. Returns 0 if the address is not on this computer.
uint64_t bm_play(const uint8_t *address, uint64_t len, uint64_t start_ms) {
    if (!address || len > 512 || !bm_player_warm()) return 0;
    @autoreleasepool {
        NSString *text = [[NSString alloc] initWithBytes:address length:len encoding:NSASCIIStringEncoding];
        // The helper also lists each song as an HLS playlist, which AVPlayer starts much sooner.
        if (![text hasSuffix:@".m4a"]) return 0;
        text = [[text substringToIndex:len - 4] stringByAppendingString:@".m3u8"];
        NSURL *url = [NSURL URLWithString:text];
        if (![url.scheme isEqual:@"http"] || ![url.host isEqual:@"127.0.0.1"] || url.user) return 0;
        ended = broken = NO;
        seeking = 0;
        wanted = YES;
        last = (Status){.duration = -1};
        // Start on the first audio that arrives. bm_player_poll turns buffering back on.
        player.automaticallyWaitsToMinimizeStalling = NO;
        [player replaceCurrentItemWithPlayerItem:[AVPlayerItem playerItemWithURL:url]];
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
            player.volume = value ? fmin(1, (exp2(0.03917 * value + 2.82823) - 7.13431) / 100) : 0;
        } else if (action == SEEK) {
            seek_to(value / 1000.0);
        } else {
            wanted = action == PLAY;
            if (wanted) [player playImmediatelyAtRate:1];
            else [player pause];
            if (action == CLOSE) [player replaceCurrentItemWithPlayerItem:nil];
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
