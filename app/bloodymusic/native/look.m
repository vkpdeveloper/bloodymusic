// What the system asks of every app. look.c does the same for Linux and Windows.
#import <AppKit/AppKit.h>
#include <stdint.h>

// 1 for a light system theme, plus 2 to reduce motion.
uint64_t bm_look(void) {
    @autoreleasepool {
        // The window has its own theme. The app keeps following the system.
        NSAppearanceName name = [NSApp.effectiveAppearance
            bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]];
        return ([name isEqual:NSAppearanceNameAqua] ? 1 : 0)
            | (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion ? 2 : 0);
    }
}
