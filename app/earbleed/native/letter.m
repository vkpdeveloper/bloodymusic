// The title moves at hundreds of different scales. Give Metal one fixed
// bitmap per shaped unit, sharing a single texture for the whole name.
#import <AppKit/AppKit.h>
#import <CoreText/CoreText.h>

static CGFontRef display;

void bm_display_font(const uint8_t *path, uint64_t length) {
    @autoreleasepool {
        NSString *file = [[NSString alloc] initWithBytes:path length:length encoding:NSUTF8StringEncoding];
        if (!file) return;
        CGDataProviderRef data = CGDataProviderCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:file]);
        if (!data) return;
        if (display) CGFontRelease(display);
        display = CGFontCreateWithDataProvider(data);
        CGDataProviderRelease(data);
    }
}

uint64_t bm_letter(const uint8_t *bytes, uint64_t len, uint64_t em, uint64_t w,
                   uint8_t *out, uint64_t capacity) {
    @autoreleasepool {
        if (!display || !w || w > 8192 || !em || em > 600 || capacity < 8 * w * em) return 0;
        NSString *word = [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding];
        if (!word) return 0;
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef ctx = CGBitmapContextCreate(out, w, 2 * em, 8, w * 4, space,
                                                kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        CGColorSpaceRelease(space);
        if (!ctx) return 0;
        CTFontRef font = CTFontCreateWithGraphicsFont(display, em, NULL, NULL);
        NSDictionary *attrs = @{(__bridge id)kCTFontAttributeName: (__bridge id)font,
                                (__bridge id)kCTForegroundColorFromContextAttributeName: @YES};
        NSAttributedString *text = [[NSAttributedString alloc] initWithString:word attributes:attrs];
        CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)text);
        CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
        CGContextSetTextPosition(ctx, em * .15, em * .72);
        CTLineDraw(line, ctx);
        CFRelease(line);
        CFRelease(font);
        CGContextRelease(ctx);
        for (uint64_t i = 0; i < 8 * w * em; i += 4) {
            unsigned a = out[i + 3];
            if (a && a < 255) for (int j = 0; j < 3; j++) out[i + j] = out[i + j] * 255 / a;
        }
        return 1;
    }
}
