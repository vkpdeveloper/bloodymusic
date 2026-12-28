// Standalone offscreen check. No status item, audio, helper, login or app activation.
// clang -std=c23 -fobjc-arc -framework AppKit -framework CoreText app/bloodymusic/pretend/menubar.m -o out/menu-test
#import "../native/menubar.m"
#include <assert.h>

static unsigned action;
static uint64_t value;
bool bm_media_command(unsigned a, uint64_t v) { action = a; value = v; return true; }

static void picture(NSString *folder, NSString *name) {
    assert(!panel.visible && !panel.keyWindow);
    [panel.contentView layoutSubtreeIfNeeded];
    NSRect bounds = panel.contentView.bounds;
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:bounds.size.width * 2
        pixelsHigh:bounds.size.height * 2 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    bitmap.size = bounds.size;
    NSGraphicsContext *context = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = context;
    [panel.backgroundColor setFill];
    NSRectFill(bounds);
    [panel.contentView displayRectIgnoringOpacity:bounds inContext:context];
    [NSGraphicsContext restoreGraphicsState];
    NSString *file = [folder stringByAppendingPathComponent:[name stringByAppendingString:@".png"]];
    assert([[bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:file atomically:YES]);
}

static void key(unsigned short code) {
    NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0 timestamp:0
        windowNumber:0 context:nil characters:@"" charactersIgnoringModifiers:@"" isARepeat:NO keyCode:code];
    assert([panel handleKey:event]);
}

static NSArray *rows(NSArray *titles, BOOL lists) {
    NSMutableArray *result = [NSMutableArray array];
    for (NSString *title in titles) {
        [result addObject:@{@"title":title, @"artist":@"Mira Sol", @"url":title, @"list":@(lists), @"row":@(result.count + 1)}];
    }
    return result;
}

static void answer(NSArray *items) {
    [panel receive:@{@"page":@(panel.generation), @"offset":@0, @"found":items}];
}

// Where the bottom of a drawn "H" ends in the search field, as text or as its placeholder.
static CGFloat drawn(NSString *text) {
    NSTextField *field = panel.search;
    [panel makeFirstResponder:nil];
    NSAttributedString *before = field.placeholderAttributedString;
    field.stringValue = text;
    if (!text.length) {
        field.placeholderAttributedString = [[NSAttributedString alloc] initWithString:@"H"
            attributes:[before attributesAtIndex:0 effectiveRange:NULL]];
    }
    NSRect bounds = field.bounds;
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:bounds.size.width * 2
        pixelsHigh:bounds.size.height * 2 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    bitmap.size = bounds.size;
    [field displayRectIgnoringOpacity:bounds inContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
    NSInteger last = -1;
    for (NSInteger y = 0; y < bitmap.pixelsHigh; y++) {
        for (NSInteger x = 0; x < 60; x++) if ([bitmap colorAtX:x y:y].alphaComponent > 0.4) last = y;
    }
    assert(last >= 0);
    field.placeholderAttributedString = before;
    field.stringValue = @"";
    return (last + 1) / 2.0;
}

// The cursor stands on the same line as the letters beside it, empty and typed.
static void cursor(NSString *text) {
    CGFloat baseline = drawn(text);
    NSTextField *field = panel.search;
    field.stringValue = text;
    assert([panel makeFirstResponder:field]);
    NSTextView *editor = (NSTextView *)field.currentEditor;
    assert([editor.insertionPointColor isEqual:red]);
    CGFloat stands = [editor convertPoint:NSMakePoint(0, field.font.ascender) toView:field].y;
    if (fabs(stands - baseline) >= 1) printf("Cursor line %.1f, letters %.1f\n", stands, baseline);
    assert(fabs(stands - baseline) < 1);
    field.stringValue = @"";
}

static void drag(NSEventType type, CGFloat x) {
    NSPoint at = [panel.seek convertPoint:NSMakePoint(x, 16) toView:nil];
    NSEvent *event = [NSEvent mouseEventWithType:type location:at modifierFlags:0 timestamp:0 windowNumber:0
        context:nil eventNumber:0 clickCount:1 pressure:1];
    if (type == NSEventTypeLeftMouseDown) [panel.seek mouseDown:event];
    else if (type == NSEventTypeLeftMouseDragged) [panel.seek mouseDragged:event];
    else [panel.seek mouseUp:event];
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        assert(argc == 2);
        [NSApplication sharedApplication];
        NSString *folder = @(argv[1]);
        panel = [BMPanel new];
        [panel now:&(Media){0}];
        picture(folder, @"signed-out");
        assert([panel makeFirstResponder:panel.open]);
        key(48);
        assert(panel.firstResponder == panel.quit);
        NSArray *names = rows(@[@"For you", @"New releases", @"Liked songs", @"History", @"Night drive",
            @"Slow mornings", @"Red hours", @"On repeat", @"Explore", @"Library"], YES);
        NSArray *songs = rows(@[@"Copper Skies", @"Midnight on Marine Drive", @"City Lights", @"Deep Water",
            @"The Sound of Footsteps on the Staircase After Everyone Has Gone Home", @"Orchard", @"Garden"], NO);
        NSDictionary *library = @{@"names":names, @"queue":songs, @"current":@1, @"source":@"Liked songs"};
        [panel receive:library];
        [panel status:2 position:0 error:@""];
        picture(folder, @"idle");
        cursor(@"");
        cursor(@"H");
        Media now = {.track=1, .status=BM_PLAYING, .duration=241000, .art=1, .can_next=1, .title="Copper Skies", .artist="Mira Sol"};
        [panel now:&now];
        NSImage *cover = [[NSImage alloc] initWithContentsOfFile:@"app/bloodymusic/pretend/covers/c01.jpg"];
        assert(cover);
        bm_menu_cover(1, cover);
        [panel status:2 position:93000 error:@""];
        picture(folder, @"playing");
        assert([panel.seek.cell.accessibilityValueDescription isEqual:@"1:33 of 4:01"]);
        assert([panel.seek.cell.accessibilityRole isEqual:NSAccessibilitySliderRole]);
        assert([panel.table.accessibilityRole isEqual:NSAccessibilityListRole]);
        assert([panel.toggle.cell.accessibilityLabel isEqual:@"Pause"]);
        assert([panel.toggle.cell.accessibilityRole isEqual:NSAccessibilityButtonRole]);
        assert([panel.search.cell.accessibilityLabel isEqual:@"Search songs"]);
        assert([panel.search.cell.accessibilityRole isEqual:NSAccessibilityTextFieldRole]);
        BMRow *row = [panel.table viewAtColumn:0 row:2 makeIfNecessary:YES];
        assert([row.play.cell.accessibilityLabel isEqual:@"Current, Play Liked songs"]);
        assert([row.inside.cell.accessibilityLabel isEqual:@"Browse Liked songs"]);
        assert([panel.seek.cell.accessibilityLabel isEqual:@"Playback position"]);
        assert([panel.table.accessibilityRows count] == names.count);
        assert([panel makeFirstResponder:panel.table]);
        key(48);
        assert(panel.firstResponder == panel.seek);
        key(48);
        assert(panel.firstResponder == panel.previous);
        assert([panel makeFirstResponder:panel.table]);
        NSArray *tree = NSAccessibilityUnignoredChildren(panel.contentView.subviews);
        assert([tree containsObject:panel.seek.cell] && [tree containsObject:panel.toggle.cell]);
        [panel.toggle.cell accessibilityPerformPress];
        assert(action == BM_TOGGLE);
        [row.play.cell accessibilityPerformPress];
        assert([panel.commands.lastObject[@"action"] isEqual:@"play"]);
        [panel.commands removeAllObjects];
        key(49);
        assert(action == BM_TOGGLE);
        now.status = BM_PAUSED;
        [panel now:&now];
        [panel status:3 position:93000 error:@""];
        picture(folder, @"paused-light");
        assert([panel.toggle.cell.accessibilityLabel isEqual:@"Play"]);
        key(125); key(125); key(125);
        assert(panel.table.selectedRow == 2);
        picture(folder, @"keys");
        key(36);
        assert([panel.commands.lastObject[@"action"] isEqual:@"play"]);
        key(124);
        assert([panel.commands.lastObject[@"action"] isEqual:@"menuList"]);
        answer(songs);
        picture(folder, @"inside");
        key(125); key(125); key(36);
        assert([panel.commands.lastObject[@"action"] isEqual:@"open"] && [panel.commands.lastObject[@"row"] intValue] == 2);
        key(53);
        assert(panel.page == Home);
        [panel showQueue];
        key(125); key(125); key(36);
        assert([panel.commands.lastObject[@"action"] isEqual:@"jump"]);
        picture(folder, @"queue");
        key(53);
        [panel.commands removeAllObjects];
        NSNotification *typed = [NSNotification notificationWithName:NSControlTextDidChangeNotification object:panel.search];
        panel.search.stringValue = @"Mira";
        [panel controlTextDidChange:typed];
        panel.search.stringValue = @"Mira Sol";
        [panel controlTextDidChange:typed];
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.16]];
        uint8_t json[4096];
        uint64_t size = bm_menu_poll(json, sizeof json);
        NSDictionary *query = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:json length:size] options:0 error:nil];
        assert([query[@"action"] isEqual:@"menuFind"] && [query[@"value"] isEqual:@"Mira Sol"] && !panel.commands.count);
        answer(songs);
        [panel status:2 position:93000 error:@""];
        picture(folder, @"search");
        key(36);
        assert([panel.commands.lastObject[@"action"] isEqual:@"radio"]);
        panel.search.stringValue = @"Mira Sol zzz";
        [panel controlTextDidChange:typed];
        answer(@[]);
        picture(folder, @"empty");
        key(53);
        [panel showQueue];
        NSArray *mixed = rows(@[@"रात की धुन", @"ગુજરાતી ગીતો", @"மாலை இசை", @"ليلة على البحر 🌙",
            @"שיר לילה", @"星空のドライブ ✨", @"Moonrise 🌕"], NO);
        [panel receive:@{@"queue":mixed, @"names":names, @"current":@1}];
        now.track++;
        strcpy(now.title, "रात की धुन 🌙, ગુજરાતી ગીતો, மாலை இசை, ليلة على البحر");
        [panel now:&now];
        [panel status:2 position:8000 error:@""];
        picture(folder, @"scripts");
        [panel applyContrast:YES];
        picture(folder, @"contrast");
        [panel applyContrast:NO];
        [panel.table scrollRowToVisible:6];
        picture(folder, @"scrolled");
        [panel.table scrollRowToVisible:0];
        assert([panel.elapsed.stringValue isEqual:@"0:08"]);
        assert([panel makeFirstResponder:panel.seek]);
        key(124);
        assert(action == BM_SEEK && value == 13000);
        key(123);
        assert(value == 8000);
        // Dragging never waits in a loop, ignores the player's position and seeks once, on release.
        action = 0;
        drag(NSEventTypeLeftMouseDown, 40);
        drag(NSEventTypeLeftMouseDragged, NSWidth(panel.seek.bounds) / 2);
        [panel status:2 position:9000 error:@""];
        assert(!action && fabs(panel.seek.doubleValue - 120.5) < 1 && [panel.elapsed.stringValue hasPrefix:@"2:0"]);
        drag(NSEventTypeLeftMouseUp, NSWidth(panel.seek.bounds) / 2);
        assert(action == BM_SEEK && llabs((long long)value - 120500) < 1000);
        // Another song starts before its details are known: the last ones stay until then.
        NSImage *before = panel.cover.image;
        NSString *title = panel.song.stringValue;
        Media next = {.track=now.track + 1, .status=BM_BUFFERING};
        [panel now:&next];
        assert(before && panel.cover.image == before && [panel.song.stringValue isEqual:title] && !panel.song.hidden);
        assert([panel.toggle.cell.accessibilityLabel isEqual:@"Pause"]);
        now.status = BM_STOPPED;
        [panel now:&now];
        [panel status:2 position:8000 error:@"Could not play this song."];
        assert([panel.toggle.cell.accessibilityLabel isEqual:@"Play"] && [panel.artist.stringValue hasPrefix:@"Could not"]);
        picture(folder, @"failed");
        // The same song in a refreshed History has another row number.
        NSArray *history = @[@{@"title":@"Copper Skies", @"artist":@"", @"url":@"https://music.youtube.com/watch?v=aaaaaaaaaaa", @"list":@NO, @"row":@90}];
        [panel receive:@{@"queue":@[], @"names":names, @"current":@7, @"source":@"History", @"video":@"aaaaaaaaaaa"}];
        [panel.path addObject:names[3]];
        [panel navigate:Inside];
        answer(history);
        assert([panel marks:history[0]]);
        [panel receive:@{@"queue":@[], @"names":names, @"current":@7, @"source":@"Liked songs", @"video":@"aaaaaaaaaaa"}];
        assert(![panel marks:history[0]] && [panel marks:names[2]]);
        key(53);
        [panel status:0 position:0 error:@""];
        assert(!panel.track && !panel.rows.count && !panel.commands.count && !panel.cover.image);
        [panel status:2 position:0 error:@""];
        assert(!panel.rows.count);
        bm_menu_cover(1, cover);
        assert(!panel.cover.image);
        [panel receive:library];
        assert(panel.rows.count == names.count);
        [panel.path addObject:@{@"title":@"Long, very long, much longer than expected, with a long name 🌙", @"url":@"Long"}];
        [panel navigate:Inside];
        answer(songs);
        picture(folder, @"long-list");
        assert([panel.search.placeholderAttributedString.string hasSuffix:@"…"]);
        NSUInteger stale = panel.generation;
        [panel status:0 position:0 error:@""];
        [panel status:2 position:0 error:@""];
        [panel receive:@{@"page":@(stale), @"offset":@0, @"found":songs}];
        assert(panel.page == Home && !panel.rows.count && !panel.commands.count);
        [panel openApp];
        [panel quitApp];
        assert([panel.commands.firstObject[@"action"] isEqual:@"menuOpen"]);
        assert([panel.commands.lastObject[@"action"] isEqual:@"menuQuit"]);
        assert(!panel.visible && !panel.keyWindow);
        puts("Offscreen panel, keyboard, accessibility, playback and session checks passed");
    }
}
