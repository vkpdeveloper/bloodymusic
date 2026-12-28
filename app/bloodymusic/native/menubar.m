#import <AppKit/AppKit.h>
#import <CoreText/CoreText.h>
#include "media.h"

static const CGFloat width = 360, height = 530;
static NSColor *ink, *dim, *rest, *red, *line;
static NSFont *font(NSString *face, CGFloat size) {
    return [NSFont fontWithName:[@"GoogleSans-BM" stringByAppendingString:face] size:size] ?: [NSFont systemFontOfSize:size];
}

// Editable placeholders clip instead of truncating. Never cut an emoji or
// a combining sequence, and keep the full name for accessibility.
static NSString *fit(NSString *text, NSFont *face, CGFloat available) {
    NSDictionary *attrs = @{NSFontAttributeName:face};
    if ([text sizeWithAttributes:attrs].width <= available) return text;
    __block NSString *result = @"…";
    [text enumerateSubstringsInRange:NSMakeRange(0, text.length) options:NSStringEnumerationByComposedCharacterSequences
        usingBlock:^(NSString *part, NSRange range, NSRange enclosed, BOOL *stop) {
            NSString *candidate = [[text substringToIndex:NSMaxRange(range)] stringByAppendingString:@"…"];
            if ([candidate sizeWithAttributes:attrs].width > available) *stop = YES;
            else result = candidate;
        }];
    return result;
}

static NSColor *rgb(unsigned color) {
    return [NSColor colorWithSRGBRed:(color >> 16) / 255.0 green:(color >> 8 & 255) / 255.0
                               blue:(color & 255) / 255.0 alpha:1];
}

static NSString *clockText(double seconds) {
    NSInteger n = MAX(0, (NSInteger)seconds);
    return [NSString stringWithFormat:@"%ld:%02ld", n / 60, n % 60];
}

static NSImage *symbol(NSString *name, CGFloat size) {
    NSImage *image = [NSImage imageWithSystemSymbolName:name accessibilityDescription:nil];
    return [image imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:size weight:NSFontWeightMedium]];
}

@interface BMView : NSView
@end
@implementation BMView
- (BOOL)isFlipped { return YES; }
@end

// Keep the native track, hit testing, keyboard and accessibility actions.
@interface BMSeekCell : NSSliderCell
@end
@implementation BMSeekCell
- (NSString *)accessibilityValueDescription {
    return [NSString stringWithFormat:@"%@ of %@", clockText(self.doubleValue), clockText(self.maxValue)];
}
- (void)drawBarInside:(NSRect)bounds flipped:(BOOL)flipped {
    NSRect bar = NSMakeRect(NSMinX(bounds), NSMidY(bounds) - 1.5, NSWidth(bounds), 3);
    [line setFill];
    NSRectFill(bar);
    bar.size.width = MAX(0, NSMidX([self knobRectFlipped:flipped]) - NSMinX(bar));
    [red setFill];
    NSRectFill(bar);
}
- (void)drawKnob:(NSRect)rect {
    [red setFill];
    [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(NSMidX(rect) - 5, NSMidY(rect) - 5, 10, 10)] fill];
}
@end

@interface BMSeek : NSSlider
@property BOOL dragging;
@end
@implementation BMSeek
+ (Class)cellClass { return BMSeekCell.class; }
// NSSlider follows the pointer in a loop of its own, which would stop the
// player and the main window until the button is let go.
- (void)follow:(NSEvent *)event {
    CGFloat edge = [self.cell knobThickness] / 2;
    CGFloat x = [self convertPoint:event.locationInWindow fromView:nil].x;
    self.doubleValue = self.maxValue * MIN(1, MAX(0, (x - edge) / (NSWidth(self.bounds) - 2 * edge)));
    [self sendAction:self.action to:self.target];
}
- (void)mouseDown:(NSEvent *)event {
    if (!self.enabled) return;
    self.dragging = YES;
    [self follow:event];
}
- (void)mouseDragged:(NSEvent *)event {
    if (self.dragging) [self follow:event];
}
- (void)mouseUp:(NSEvent *)event {
    if (!self.dragging) return;
    self.dragging = NO;
    [self follow:event];
}
@end

@interface BMSearchCell : NSTextFieldCell
@end
@implementation BMSearchCell
- (NSText *)setUpFieldEditorAttributes:(NSText *)editor {
    editor = [super setUpFieldEditorAttributes:editor];
    ((NSTextView *)editor).insertionPointColor = red;
    return editor;
}
@end

@interface BMSearch : NSTextField
@end
@implementation BMSearch
+ (Class)cellClass { return BMSearchCell.class; }
@end

// Never use single line mode here. It puts every size of this font on the same
// baseline, which cuts off tall letters and parts the cursor from the text.
static NSTextField *label(NSView *parent, NSRect frame, NSFont *face) {
    NSTextField *text = [NSTextField labelWithString:@""];
    text.frame = frame;
    text.font = face;
    text.lineBreakMode = NSLineBreakByTruncatingTail;
    text.maximumNumberOfLines = 1;
    [parent addSubview:text];
    return text;
}

static NSButton *button(NSView *parent, NSRect frame, NSString *name, id target, SEL action) {
    NSButton *b = [NSButton buttonWithTitle:@"" target:target action:action];
    b.frame = frame;
    b.bordered = NO;
    b.cell.accessibilityLabel = name;
    [parent addSubview:b];
    return b;
}

static void word(NSButton *b, NSString *name, NSColor *color) {
    b.attributedTitle = [[NSAttributedString alloc] initWithString:name
        attributes:@{NSFontAttributeName:font(@"Medium", 15), NSForegroundColorAttributeName:color}];
}

@interface BMRow : BMView
@property NSButton *play, *inside;
@property NSTextField *title, *artist, *dot;
@end
@implementation BMRow
- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    for (NSTrackingArea *area in self.trackingAreas) [self removeTrackingArea:area];
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingInVisibleRect | NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways
        owner:self userInfo:nil]];
}
- (void)bright:(BOOL)on {
    self.title.textColor = on ? ink : rest;
    self.artist.textColor = on ? rest : dim;
    self.inside.contentTintColor = on ? ink : dim;
}
- (void)mouseEntered:(NSEvent *)event { [self bright:YES]; }
- (void)mouseExited:(NSEvent *)event {
    NSTableRowView *row = (NSTableRowView *)self.superview;
    [self bright:row.selected];
}
@end

typedef NS_ENUM(NSInteger, BMPage) { Home, Inside, Search, Queue };

@interface BMPanel : NSPanel <NSTableViewDataSource, NSTableViewDelegate, NSTextFieldDelegate>
@property NSStatusItem *item;
@property NSImageView *cover;
@property NSTextField *song, *artist, *elapsed, *duration, *search, *message;
@property NSButton *previous, *toggle, *next, *back, *queue, *open, *quit;
@property BMSeek *seek;
@property NSScrollView *scroll;
@property NSTableView *table;
@property BMPage page;
@property NSArray<NSDictionary *> *rows, *names, *upcoming;
@property NSMutableArray<NSDictionary *> *commands, *path;
@property NSString *source, *failure, *performer, *video;
@property NSUInteger generation, current, artwork, track;
@property BOOL signedIn, light, contrast, more, playing;
@property id outside;
@end

@implementation BMPanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }

- (instancetype)init {
    self = [super initWithContentRect:NSMakeRect(0, 0, width, height)
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:YES];
    if (!self) return nil;
    self.level = NSStatusWindowLevel;
    self.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary |
        NSWindowCollectionBehaviorIgnoresCycle;
    self.hidesOnDeactivate = NO;
    self.canHide = NO;
    self.animationBehavior = NSWindowAnimationBehaviorNone;
    self.hasShadow = YES;
    self.releasedWhenClosed = NO;
    self.title = @"Bloody Music";
    self.excludedFromWindowsMenu = YES;
    _commands = [NSMutableArray array];
    _path = [NSMutableArray array];
    _names = _upcoming = _rows = @[];
    _failure = @"";
    for (NSString *face in @[@"display", @"medium", @"regular"]) {
        NSString *file = [NSString stringWithFormat:@"app/bloodymusic/fonts/google-sans-%@.ttf", face];
        CTFontManagerRegisterFontsForURL((__bridge CFURLRef)[NSURL fileURLWithPath:file], kCTFontManagerScopeProcess, NULL);
    }

    NSView *v = [[BMView alloc] initWithFrame:NSMakeRect(0, 0, width, height)];
    self.contentView = v;
    _cover = [[NSImageView alloc] initWithFrame:NSMakeRect(22, 22, 68, 68)];
    _cover.imageScaling = NSImageScaleProportionallyUpOrDown;
    _cover.wantsLayer = YES;
    _cover.layer.cornerRadius = 5;
    _cover.layer.masksToBounds = YES;
    _cover.cell.accessibilityElement = NO;
    [v addSubview:_cover];
    _song = label(v, NSMakeRect(104, 26, 236, 32), font(@"Display", 21));
    _artist = label(v, NSMakeRect(104, 60, 236, 24), font(@"Regular", 15));
    _seek = [[BMSeek alloc] initWithFrame:NSMakeRect(19, 94, 322, 32)];
    _seek.cell.accessibilityLabel = @"Playback position";
    _seek.target = self;
    _seek.action = @selector(seekTo:);
    _seek.continuous = YES;
    [v addSubview:_seek];
    _elapsed = label(v, NSMakeRect(20, 135, 72, 22), font(@"Regular", 14));
    _duration = label(v, NSMakeRect(268, 135, 72, 22), font(@"Regular", 14));
    _duration.alignment = NSTextAlignmentRight;
    _previous = button(v, NSMakeRect(98, 122, 48, 44), @"Previous", self, @selector(transport:));
    _previous.image = symbol(@"backward.end.fill", 16);
    _previous.tag = BM_PREVIOUS;
    _toggle = button(v, NSMakeRect(154, 122, 52, 44), @"Play", self, @selector(transport:));
    _toggle.tag = BM_TOGGLE;
    _next = button(v, NSMakeRect(214, 122, 48, 44), @"Next", self, @selector(transport:));
    _next.image = symbol(@"forward.end.fill", 16);
    _next.tag = BM_NEXT;
    _back = button(v, NSZeroRect, @"Back", self, @selector(goBack));
    _back.image = symbol(@"chevron.left", 14);
    _search = [[BMSearch alloc] initWithFrame:NSZeroRect];
    _search.bordered = NO;
    _search.drawsBackground = NO;
    _search.focusRingType = NSFocusRingTypeNone;
    _search.font = font(@"Medium", 18);
    _search.cell.scrollable = YES;
    _search.cell.lineBreakMode = NSLineBreakByTruncatingTail;
    _search.cell.accessibilityLabel = @"Search songs";
    _search.delegate = self;
    [v addSubview:_search];
    _queue = button(v, NSZeroRect, @"Queue", self, @selector(showQueue));
    _scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(0, 220, width, 264)];
    _scroll.drawsBackground = NO;
    _scroll.contentView.postsBoundsChangedNotifications = YES;
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(loadMore)
        name:NSViewBoundsDidChangeNotification object:_scroll.contentView];
    _table = [[NSTableView alloc] initWithFrame:_scroll.bounds];
    _table.headerView = nil;
    _table.columnAutoresizingStyle = NSTableViewLastColumnOnlyAutoresizingStyle;
    _table.backgroundColor = NSColor.clearColor;
    _table.selectionHighlightStyle = NSTableViewSelectionHighlightStyleNone;
    _table.focusRingType = NSFocusRingTypeNone;
    _table.style = NSTableViewStylePlain;
    _table.intercellSpacing = NSZeroSize;
    _table.usesAutomaticRowHeights = NO;
    _table.accessibilityRole = NSAccessibilityListRole;
    NSTableColumn *column = [[NSTableColumn alloc] initWithIdentifier:@"songs"];
    column.width = width;
    [_table addTableColumn:column];
    _table.delegate = self;
    _table.dataSource = self;
    _scroll.documentView = _table;
    [v addSubview:_scroll];
    _message = label(v, NSZeroRect, font(@"Regular", 16));
    _open = button(v, NSZeroRect, @"Open Bloody Music", self, @selector(openApp));
    _quit = button(v, NSZeroRect, @"Quit Bloody Music", self, @selector(quitApp));
    [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self selector:@selector(colors)
        name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification object:nil];
    [self colors];
    return self;
}

- (void)colors {
    [self applyContrast:NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast];
}

- (void)applyContrast:(BOOL)contrast {
    _contrast = contrast;
    self.appearance = [NSAppearance appearanceNamed:_light ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua];
    self.backgroundColor = _light ? rgb(0xf4f8fc) : NSColor.blackColor;
    ink = _light ? rgb(0x090d13) : NSColor.whiteColor;
    rest = _light ? rgb(_contrast ? 0x25303e : 0x414b58) : rgb(_contrast ? 0xd5dae2 : 0xafb4bd);
    dim = _contrast ? rest : (_light ? rgb(0x5e6874) : rgb(0x8b9099));
    line = _contrast ? dim : (_light ? rgb(0xcfd8e2) : rgb(0x2b2e33));
    red = _light ? rgb(0xcf1029) : rgb(0xf0142b);
    _song.textColor = _search.textColor = ink;
    ((NSTextView *)_search.currentEditor).insertionPointColor = red;
    _elapsed.textColor = _duration.textColor = _artist.textColor = _message.textColor = dim;
    _toggle.contentTintColor = _previous.contentTintColor = _next.contentTintColor = ink;
    _back.contentTintColor = dim;
    word(_queue, @"Queue", rest);
    word(_open, @"Open Bloody Music", dim);
    word(_quit, @"Quit", dim);
    [self layoutPanel];
    [_table reloadData];
}

- (void)layoutPanel {
    BOOL known = _song.stringValue.length && _signedIn;
    for (NSView *v in @[_cover, _song, _artist, _elapsed, _duration, _seek, _previous, _toggle, _next]) v.hidden = !known;
    BOOL home = _page == Home;
    BOOL queue = _page == Queue;
    _queue.hidden = !known || queue;
    _back.hidden = !_signedIn || home;
    _scroll.hidden = _search.hidden = !_signedIn;
    CGFloat y = known ? 173 : 12;
    CGFloat h = _signedIn ? height : 60;
    if (self.frame.size.height != h) {
        NSRect f = self.frame;
        f.origin.y += f.size.height - h;
        f.size.height = h;
        [self setFrame:f display:NO];
    }
    _back.frame = NSMakeRect(2, y, 40, 42);
    _queue.frame = NSMakeRect(272, y, 84, 42);
    CGFloat x = home ? 20 : 44;
    _search.frame = NSMakeRect(x, y + 10, (_queue.hidden ? 340 : 266) - x, 28);
    NSString *title = queue ? @"Queue" : _page == Inside ? _path.lastObject[@"title"] : @"Search";
    _search.placeholderAttributedString = [[NSAttributedString alloc] initWithString:fit(title, _search.font, NSWidth(_search.frame) - 8)
        attributes:@{NSFontAttributeName:_search.font, NSForegroundColorAttributeName:home ? dim : ink}];
    _table.accessibilityLabel = home ? @"Your lists" : _page == Search ? @"Search results" : title;
    _scroll.frame = NSMakeRect(0, y + 45, width, MAX(0, h - y - 95));
    _message.frame = NSMakeRect(20, y + 58, 320, 30);
    _message.hidden = !_signedIn || _rows.count > 0;
    _open.frame = NSMakeRect(14, h - 48, 152, 40);
    _quit.frame = NSMakeRect(292, h - 48, 66, 40);
}

- (void)send:(NSString *)action value:(NSString *)value row:(NSUInteger)row {
    [_commands addObject:@{@"action":action, @"value":value, @"row":@(row)}];
}

- (void)openApp { [self dismiss]; [self send:@"menuOpen" value:@"" row:0]; }
- (void)quitApp { [self dismiss]; [self send:@"menuQuit" value:@"" row:0]; }
- (void)transport:(NSButton *)sender {
    if (sender.enabled && _track) bm_media_command((unsigned)sender.tag, 0);
}
- (void)seekTo:(NSSlider *)sender {
    _elapsed.stringValue = clockText(sender.doubleValue);
    if (!_seek.dragging)
        bm_media_command(BM_SEEK, llround(sender.doubleValue * 1000));
}

- (void)displayRows:(NSArray *)rows reset:(BOOL)reset {
    if (reset) {
        [_table deselectAll:nil];
        [_scroll.contentView scrollToPoint:NSZeroPoint];
    }
    _rows = rows;
    _table.rowHeight = _page == Home ? 44 : 52;
    [self layoutPanel];
    [_table reloadData];
    [self loadMore];
}

- (void)navigate:(BMPage)page {
    _generation++;
    if (_signedIn && (_page == Search || _page == Inside) && (page == Home || page == Queue)) {
        [self send:@"menuFind" value:@"" row:_generation];
    }
    _more = NO;
    _page = page;
    if (page != Search) _search.stringValue = @"";
    if (self.visible && page != Search && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
        [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
            context.duration = 0.14;
            self.scroll.alphaValue = 0.95;
            self.scroll.animator.alphaValue = 1;
        } completionHandler:nil];
    }
    if (page == Home || page == Queue) {
        _message.stringValue = page == Queue ? @"No songs in the queue" : @"";
        [self displayRows:page == Home ? _names : _upcoming reset:YES];
    } else {
        _message.stringValue = @"Searching…";
        if (page == Inside) {
            _message.stringValue = @"Loading…";
            [self send:@"menuList" value:_path.lastObject[@"url"] row:_generation];
        }
        [self displayRows:@[] reset:YES];
    }
    if (self.isKeyWindow && !_search.currentEditor) [self makeFirstResponder:_signedIn ? _search : _open];
}

- (void)showQueue {
    [_path removeAllObjects];
    [self navigate:Queue];
}

- (void)goBack {
    if (_page == Home) { [self dismiss]; return; }
    if (_page == Inside) [_path removeLastObject];
    [self navigate:_path.count ? Inside : Home];
}

- (void)controlTextDidChange:(NSNotification *)note {
    if ([(NSTextView *)_search.currentEditor hasMarkedText]) return;
    NSString *query = [_search.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!query.length) { [self navigate:_path.count ? Inside : Home]; return; }
    [self navigate:Search];
    NSUInteger generation = _generation;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if (generation != self.generation || !self.signedIn) return;
        [self send:@"menuFind" value:query row:generation];
        // The timer can fire inside the host's idle wait.
        [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint
            modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
    });
}

- (void)loadMore {
    if (!_more || !_rows.count || NSMaxY(_table.visibleRect) < (_rows.count - MIN(_rows.count, 8)) * _table.rowHeight) return;
    _more = NO;
    [self send:@"menuMore" value:@(_rows.count).stringValue row:_generation];
}

- (void)receive:(NSDictionary *)data {
    NSUInteger page = [data[@"page"] unsignedIntegerValue];
    if (page) {
        if (page != _generation || !_signedIn || [data[@"offset"] unsignedIntegerValue] != _rows.count) return;
        _message.stringValue = [data[@"error"] length] ? data[@"error"] : _page == Search ? @"No results" : @"No songs";
        _more = [data[@"more"] boolValue];
        [self displayRows:[_rows arrayByAddingObjectsFromArray:data[@"found"]] reset:NO];
        return;
    }
    BOOL changed = _current != [data[@"current"] unsignedIntegerValue] || ![_source isEqual:data[@"source"]] ||
        ![_video isEqual:data[@"video"]];
    _names = data[@"names"];
    _source = data[@"source"];
    _video = data[@"video"];
    _current = [data[@"current"] unsignedIntegerValue];
    NSArray *queue = data[@"queue"];
    NSUInteger index = [queue indexOfObjectPassingTest:^BOOL(NSDictionary *row, NSUInteger i, BOOL *stop) {
        return [row[@"row"] unsignedIntegerValue] == self.current;
    }];
    _upcoming = index == NSNotFound ? queue : [queue subarrayWithRange:NSMakeRange(index, queue.count - index)];
    NSArray *rows = _page == Home ? _names : _page == Queue ? _upcoming : _rows;
    if (![rows isEqual:_rows]) [self displayRows:rows reset:NO];
    else if (changed) [_table reloadData];
}

// The same rules as playing() in state.blood, so both windows mark the same row.
- (BOOL)marks:(NSDictionary *)item {
    if ([item[@"list"] boolValue]) return [_source isEqual:item[@"url"]];
    if (_current && [item[@"row"] unsignedIntegerValue] == _current) return YES;
    // A search result plays without a list. History can have new row numbers after a refresh.
    BOOL loose = _page == Search ? !_source.length : _page == Inside && [_source isEqual:_path.lastObject[@"url"]];
    if (!loose || !_video.length || ![item[@"url"] containsString:[@"v=" stringByAppendingString:_video]]) return NO;
    for (NSDictionary *other in _rows) if ([other[@"row"] unsignedIntegerValue] == _current) return NO;
    return YES;
}

- (NSInteger)numberOfRowsInTableView:(NSTableView *)table { return _rows.count; }

- (NSView *)tableView:(NSTableView *)table viewForTableColumn:(NSTableColumn *)column row:(NSInteger)i {
    NSDictionary *item = _rows[i];
    BOOL list = [item[@"list"] boolValue], home = _page == Home;
    NSString *name = item[@"title"], *artist = list ? @"" : item[@"artist"];
    CGFloat h = table.rowHeight, w = column.width;
    BMRow *row = [[BMRow alloc] initWithFrame:NSMakeRect(0, 0, w, h)];
    row.title = label(row, NSMakeRect(20, home ? 8 : artist.length ? 3 : 15, w - (list ? 72 : 40), home ? 32 : 25),
        font(home ? @"Display" : @"Medium", home ? 22 : 16));
    row.title.stringValue = name;
    row.title.cell.accessibilityElement = NO;
    if (artist.length) {
        row.artist = label(row, NSMakeRect(20, 26, w - 40, 23), font(@"Regular", 14));
        row.artist.stringValue = artist;
        row.artist.cell.accessibilityElement = NO;
    }
    NSString *spoken = artist.length ? [NSString stringWithFormat:@"%@, %@", name, artist] : name;
    row.play = button(row, NSMakeRect(0, 0, w - (list ? 48 : 0), h), [@"Play " stringByAppendingString:spoken], self, @selector(choose:));
    row.play.tag = i;
    if (list) {
        row.inside = button(row, NSMakeRect(w - 48, 0, 48, h), [@"Browse " stringByAppendingString:name], self, @selector(browse:));
        row.inside.image = symbol(@"chevron.right", 13);
        row.inside.tag = i;
    }
    if ([self marks:item]) {
        row.dot = label(row, NSMakeRect(6, h / 2 - (home ? 9 : 11), 12, 22), font(@"Medium", 16));
        row.dot.stringValue = @"•";
        row.dot.textColor = red;
        row.dot.cell.accessibilityElement = NO;
        row.play.cell.accessibilityLabel = [@"Current, " stringByAppendingString:row.play.cell.accessibilityLabel];
    }
    [row bright:i == table.selectedRow];
    return row;
}

- (void)tableViewSelectionDidChange:(NSNotification *)note {
    [_table enumerateAvailableRowViewsUsingBlock:^(NSTableRowView *view, NSInteger i) {
        [(BMRow *)[view viewAtColumn:0] bright:view.selected];
    }];
}

- (void)choose:(NSButton *)sender {
    NSDictionary *item = _rows[sender.tag];
    NSString *action = [item[@"list"] boolValue] ? @"play" : _page == Search ? @"radio" : _page == Queue ? @"jump" : @"open";
    [self send:action value:item[@"url"] row:[item[@"row"] unsignedIntegerValue]];
    BMRow *row = (BMRow *)sender.superview;
    if (!NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
        NSPoint origin = row.title.frame.origin;
        [row.title setFrameOrigin:NSMakePoint(origin.x + 3, origin.y)];
        [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
            context.duration = 0.16;
            [row.title.animator setFrameOrigin:origin];
        } completionHandler:nil];
    }
}

- (void)browse:(NSButton *)sender {
    [_path addObject:_rows[sender.tag]];
    [self navigate:Inside];
}

- (BOOL)handleKey:(NSEvent *)event {
    if (event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption)) return NO;
    NSTextView *editor = (NSTextView *)_search.currentEditor;
    if (editor.hasMarkedText) return NO;
    NSInteger i = _table.selectedRow;
    BOOL editing = editor && _search.stringValue.length;
    switch (event.keyCode) {
        case 53: [self goBack]; return YES;
        case 48: {
            NSArray *order = @[_search, _table, _seek, _previous, _toggle, _next, _queue, _back, _open, _quit];
            NSInteger step = event.modifierFlags & NSEventModifierFlagShift ? -1 : 1;
            NSInteger at = [order indexOfObject:editor ? _search : self.firstResponder];
            if (at == NSNotFound) at = 0;
            for (NSUInteger n = 0; n < order.count; n++) {
                at = (at + step + (NSInteger)order.count) % (NSInteger)order.count;
                NSControl *c = order[at];
                if (!c.isHiddenOrHasHiddenAncestor && c.enabled && [self makeFirstResponder:c]) break;
            }
            return YES;
        }
        case 125: case 126:
            if (self.firstResponder == _seek || !_rows.count) return NO;
            i = MAX(0, MIN((NSInteger)_rows.count - 1, i + (event.keyCode == 125 ? 1 : -1)));
            [self makeFirstResponder:_table];
            [_table selectRowIndexes:[NSIndexSet indexSetWithIndex:i] byExtendingSelection:NO];
            [_table scrollRowToVisible:i];
            return YES;
        case 123: case 124:
            if (self.firstResponder == _seek && _seek.enabled) {
                _seek.doubleValue = MIN(_seek.maxValue, MAX(0, _seek.doubleValue + (event.keyCode == 124 ? 5 : -5)));
                [self seekTo:_seek];
                return YES;
            }
            if (editing) return NO;
            if (event.keyCode == 123 && _page != Home) { [self goBack]; return YES; }
            if (event.keyCode == 124 && i >= 0) {
                BMRow *row = [_table viewAtColumn:0 row:i makeIfNecessary:YES];
                if (row.inside) [self browse:row.inside];
                return YES;
            }
            return NO;
        case 36: case 76:
            if ([self.firstResponder isKindOfClass:NSButton.class]) {
                [(NSButton *)self.firstResponder performClick:nil];
            } else if (_rows.count) {
                BMRow *row = [_table viewAtColumn:0 row:MAX(0, i) makeIfNecessary:YES];
                [self choose:row.play];
            }
            return YES;
        case 49:
            if (editing) return NO;
            [self transport:_toggle];
            return YES;
    }
    if (!editor && _signedIn && event.characters.length && [event.characters characterAtIndex:0] >= 32 &&
        [event.characters characterAtIndex:0] < 0xf700) {
        [self makeFirstResponder:_search];
        [_search.currentEditor setSelectedRange:NSMakeRange(_search.stringValue.length, 0)];
    }
    return NO;
}

- (void)sendEvent:(NSEvent *)event {
    if (event.type == NSEventTypeKeyDown && [self handleKey:event]) return;
    [super sendEvent:event];
}

- (void)present:(NSStatusBarButton *)sender {
    if (self.visible) { [self dismiss]; return; }
    NSRect anchor = [sender.window convertRectToScreen:[sender convertRect:sender.bounds toView:nil]];
    NSRect screen = sender.window.screen.visibleFrame;
    CGFloat x = MAX(NSMinX(screen) + 6, MIN(NSMaxX(screen) - width - 6, NSMidX(anchor) - width / 2));
    [self setFrameTopLeftPoint:NSMakePoint(round(x), MIN(NSMaxY(screen), NSMinY(anchor)) - 5)];
    [self.contentView layoutSubtreeIfNeeded];
    [self orderFrontRegardless];
    [self makeKeyWindow];
    [self makeFirstResponder:_signedIn ? _search : _open];
    sender.state = NSControlStateValueOn;
    __weak BMPanel *panel = self;
    _outside = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown |
        NSEventMaskOtherMouseDown handler:^(NSEvent *event) { [panel dismiss]; }];
}

- (void)resignKeyWindow {
    [super resignKeyWindow];
    if (_outside) [self dismiss];
}

- (void)dismiss {
    if (_outside) { [NSEvent removeMonitor:_outside]; _outside = nil; }
    _item.button.state = NSControlStateValueOff;
    if (self.visible) [self orderOut:nil];
    if (_page != Home) {
        [_path removeAllObjects];
        [self navigate:Home];
    }
}

- (void)now:(const Media *)info {
    _track = info->track;
    _playing = info->status == BM_PLAYING || info->status == BM_BUFFERING;
    NSString *title = @(info->title);
    BOOL titleChanged = NO;
    // A pressed song can sound before its details are here. Until then keep the
    // last ones, like the main window does.
    if (title.length || !_track) {
        titleChanged = ![_song.stringValue isEqual:title];
        _song.stringValue = title;
        _performer = @(info->artist);
        _artist.stringValue = _failure.length ? _failure : _performer;
        // The last cover stays until bm_menu_cover brings the next one.
        if (!info->art) _cover.image = nil;
        _artwork = info->art;
        _seek.maxValue = info->duration / 1000.0;
    }
    title = _song.stringValue;
    BOOL known = title.length > 0;
    _seek.enabled = _seek.maxValue > 0;
    _duration.stringValue = clockText(_seek.maxValue);
    _next.enabled = info->can_next;
    _toggle.cell.accessibilityLabel = _playing ? @"Pause" : @"Play";
    NSString *mark = _playing ? @"pause.fill" : @"play.fill";
    _toggle.image = symbol(mark, 22);
    NSStatusBarButton *b = _item.button;
    b.image = symbol(mark, 11);
    b.imagePosition = known ? NSImageLeading : NSImageOnly;
    b.cell.lineBreakMode = NSLineBreakByTruncatingTail;
    // Reserve the same width for both marks. Keep to a small part of the
    // menu area to the right of the camera housing on a notched screen.
    CGFloat room = NSWidth(b.window.screen.auxiliaryTopRightArea);
    CGFloat length = known ? (room > 0 ? MIN(140, floor(room / 4)) : 140) : NSSquareStatusItemLength;
    if (_item.length != length) { _item.length = length; titleChanged = YES; }
    if (b && titleChanged) b.title = fit(title, b.font ?: [NSFont menuBarFontOfSize:0], _item.length - 35);
    _song.toolTip = title;
    NSString *state = _playing ? @"Playing" : info->status == BM_PAUSED ? @"Paused" : @"Stopped";
    b.cell.accessibilityLabel = known ? [NSString stringWithFormat:@"%@, %@, %@", state, title, _performer] : @"Bloody Music";
    b.toolTip = b.cell.accessibilityLabel;
    [self layoutPanel];
}

- (void)status:(NSUInteger)flags position:(uint64_t)ms error:(NSString *)error {
    BOOL signedIn = (flags & 2) != 0;
    if (_light != (flags & 1)) { _light = flags & 1; [self colors]; }
    if (signedIn != _signedIn) {
        _signedIn = signedIn;
        if (!signedIn) {
            [_commands removeAllObjects];
            [_path removeAllObjects];
            _names = _upcoming = @[];
            _source = _video = nil;
            _current = 0;
        }
        [self navigate:Home];
        if (!signedIn) [self now:&(Media){0}];
    }
    if (![_failure isEqual:error]) {
        _failure = error;
        _artist.stringValue = error.length ? error : _performer;
    }
    if (_seek.doubleValue != ms / 1000.0 && !_seek.dragging) {
        _seek.doubleValue = ms / 1000.0;
    }
    NSString *elapsed = clockText(_seek.doubleValue);
    if (![_elapsed.stringValue isEqual:elapsed]) _elapsed.stringValue = elapsed;
}
@end

static BMPanel *panel;
static __weak NSWindow *mainWindow;

void bm_menu_start(void) {
    @autoreleasepool {
        mainWindow = NSApp.mainWindow ?: NSApp.keyWindow;
        panel = [BMPanel new];
        panel.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSSquareStatusItemLength];
        NSStatusBarButton *b = panel.item.button;
        [(NSButtonCell *)b.cell setShowsStateBy:NSChangeBackgroundCellMask];
        b.target = panel;
        b.action = @selector(present:);
        [b sendActionOn:NSEventMaskLeftMouseDown];
        [panel now:&(Media){0}];
    }
}

void bm_menu_end(void) {
    @autoreleasepool {
        [panel dismiss];
        [NSStatusBar.systemStatusBar removeStatusItem:panel.item];
        panel = nil;
    }
}

void bm_menu_cover(uint64_t serial, NSImage *image) {
    if (serial == panel.artwork) panel.cover.image = image;
}

void bm_menu_now(const Media *info) {
    @autoreleasepool { [panel now:info]; }
}

void bm_menu_status(uint64_t flags, uint64_t position, const uint8_t *error, uint64_t length) {
    @autoreleasepool {
        [panel status:flags position:position error:[[NSString alloc] initWithBytes:error length:length encoding:NSUTF8StringEncoding]];
    }
}

uint64_t bm_menu_background(void) {
    @autoreleasepool {
        if (!mainWindow) mainWindow = NSApp.mainWindow;
        return mainWindow && (NSApp.hidden || mainWindow.miniaturized || !(mainWindow.occlusionState & NSWindowOcclusionStateVisible));
    }
}

void bm_menu_rows(const uint8_t *json, uint64_t length) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)json length:length freeWhenDone:NO];
        NSDictionary *rows = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (rows) [panel receive:rows];
    }
}

uint64_t bm_menu_poll(uint8_t *out, uint64_t cap) {
    if (!panel.commands.count) return 0;
    @autoreleasepool {
        NSData *data = [NSJSONSerialization dataWithJSONObject:panel.commands.firstObject options:0 error:nil];
        [panel.commands removeObjectAtIndex:0];
        if (!data || data.length > cap) return 0;
        memcpy(out, data.bytes, data.length);
        return data.length;
    }
}
