// Blood's Linux text renderer accepts scalable outlines only. Ask FreeType
// for the system emoji font's bitmap strike, preserving joined emoji.
#include <stdint.h>
#ifdef __linux__
#include <fontconfig/fontconfig.h>
#include <hb-ft.h>
#include <limits.h>

static FT_Face emoji_face(void) {
    static FT_Library library;
    static FT_Face face;
    if (library || FT_Init_FreeType(&library)) return face;
    FcPattern *want = FcNameParse((const FcChar8 *)"Noto Color Emoji");
    if (!want) return NULL;
    FcConfigSubstitute(NULL, want, FcMatchPattern);
    FcDefaultSubstitute(want);
    FcResult result;
    FcPattern *match = FcFontMatch(NULL, want, &result);
    FcPatternDestroy(want);
    if (!match) return NULL;
    FcChar8 *path;
    if (FcPatternGetString(match, FC_FILE, 0, &path) == FcResultMatch &&
        !FT_New_Face(library, (const char *)path, 0, &face) && FT_Select_Size(face, 0)) {
        FT_Done_Face(face);
        face = NULL;
    }
    FcPatternDestroy(match);
    return face;
}
#endif

uint64_t bm_emoji(const uint8_t *text, uint64_t len, uint8_t *out, uint64_t cap) {
#ifdef __linux__
    FT_Face face = emoji_face();
    if (!face || !len || len > INT_MAX) return 0;
    hb_font_t *font = hb_ft_font_create_referenced(face);
    hb_buffer_t *buf = hb_buffer_create();
    hb_buffer_add_utf8(buf, (const char *)text, (int)len, 0, (int)len);
    hb_buffer_guess_segment_properties(buf);
    hb_shape(font, buf, NULL, 0);
    unsigned count;
    hb_glyph_info_t *glyphs = hb_buffer_get_glyph_infos(buf, &count);
    FT_UInt glyph = count ? glyphs[0].codepoint : 0;
    hb_buffer_destroy(buf);
    hb_font_destroy(font);
    if (!glyph || FT_Load_Glyph(face, glyph, FT_LOAD_COLOR | FT_LOAD_RENDER)) return 0;
    const FT_Bitmap *b = &face->glyph->bitmap;
    if (b->pixel_mode != FT_PIXEL_MODE_BGRA || 4ULL * b->width * b->rows > cap) return 0;
    for (unsigned y = 0; y < b->rows; y++) {
        const uint8_t *src = b->buffer + (long)y * b->pitch;
        for (unsigned x = 0; x < b->width; x++, src += 4, out += 4) {
            unsigned a = src[3];
            for (int i = 0; i < 3; i++) out[i] = a ? src[2-i] * 255 / a : 0;
            out[3] = a;
        }
    }
    return (uint64_t)b->width << 32 | b->rows;
#else
    return 0;
#endif
}
