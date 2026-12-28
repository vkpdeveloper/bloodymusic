// Sparkle checks for a new version, asks, and installs it. It is configured in tools/Info.plist.
#import <Foundation/Foundation.h>
#include "media.h"

@interface SPUStandardUpdaterController : NSObject
- (instancetype)initWithUpdaterDelegate:(id)updater userDriverDelegate:(id)driver;
@end

static SPUStandardUpdaterController *updater;

// Loaded here instead of linked, because only the packaged app has the framework.
void bm_update_start(void) {
    @autoreleasepool {
        NSString *path = [NSBundle.mainBundle.privateFrameworksPath stringByAppendingPathComponent:@"Sparkle.framework"];
        if (!path || ![[NSBundle bundleWithPath:path] load]) return;
        updater = [[NSClassFromString(@"SPUStandardUpdaterController") alloc] initWithUpdaterDelegate:nil userDriverDelegate:nil];
    }
}
