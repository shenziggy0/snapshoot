#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

static char *copy_utf8_json(id object) {
    NSError *error = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:&error];
    if (data == nil) {
        return NULL;
    }
    char *result = malloc(data.length + 1);
    if (result == NULL) {
        return NULL;
    }
    memcpy(result, data.bytes, data.length);
    result[data.length] = '\0';
    return result;
}

static NSDictionary *box_json(CGRect box, size_t width, size_t height) {
    // Vision uses a bottom-left, normalized coordinate space.
    double x = box.origin.x * width;
    double y = (1.0 - box.origin.y - box.size.height) * height;
    return @{
        @"x": @(x),
        @"y": @(y),
        @"width": @(box.size.width * width),
        @"height": @(box.size.height * height),
    };
}

static NSArray<NSString *> *supported_languages_for_request(VNRecognizeTextRequest *request)
    API_AVAILABLE(macos(10.15)) {
    if (@available(macOS 12.0, *)) {
        return [request supportedRecognitionLanguagesAndReturnError:NULL] ?: @[];
    }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    return [VNRecognizeTextRequest
        supportedRecognitionLanguagesForTextRecognitionLevel:request.recognitionLevel
        revision:request.revision
        error:NULL] ?: @[];
#pragma clang diagnostic pop
}

static NSString *match_supported_language(NSString *preferred, NSArray<NSString *> *supported) {
    if (preferred.length == 0 || supported.count == 0) {
        return nil;
    }
    if ([supported containsObject:preferred]) {
        return preferred;
    }
    NSString *lower = [preferred lowercaseString];
    if ([lower hasPrefix:@"zh-hans"] || [lower hasPrefix:@"zh-cn"] || [lower hasPrefix:@"zh-sg"]) {
        if ([supported containsObject:@"zh-Hans"]) return @"zh-Hans";
    } else if ([lower hasPrefix:@"zh-hant"] || [lower hasPrefix:@"zh-tw"] || [lower hasPrefix:@"zh-hk"] || [lower hasPrefix:@"zh-mo"]) {
        if ([supported containsObject:@"zh-Hant"]) return @"zh-Hant";
    } else if ([lower hasPrefix:@"en"]) {
        if ([supported containsObject:@"en-US"]) return @"en-US";
    } else if ([lower hasPrefix:@"ja"]) {
        if ([supported containsObject:@"ja-JP"]) return @"ja-JP";
    } else if ([lower hasPrefix:@"ko"]) {
        if ([supported containsObject:@"ko-KR"]) return @"ko-KR";
    }
    NSArray<NSString *> *parts = [preferred componentsSeparatedByString:@"-"];
    if (parts.count > 0) {
        NSString *prefix = [[parts firstObject] stringByAppendingString:@"-"];
        for (NSString *candidate in supported) {
            if ([candidate hasPrefix:prefix]) {
                return candidate;
            }
        }
    }
    return nil;
}

static NSArray<NSString *> *build_auto_languages(NSArray<NSString *> *supported) {
    NSMutableArray<NSString *> *ordered = [NSMutableArray array];
    void (^add_if_supported)(NSString *) = ^(NSString *lang) {
        if (lang != nil && [supported containsObject:lang] && ![ordered containsObject:lang]) {
            [ordered addObject:lang];
        }
    };

    // Prioritize the user's system languages first (e.g., zh-Hans, en-US),
    // then ensure Chinese + English + common CJK are always present so mixed
    // Chinese/English screenshots do not fall back to en-US only.
    for (NSString *pref in [NSLocale preferredLanguages]) {
        add_if_supported(match_supported_language(pref, supported));
    }
    for (NSString *fallback in @[ @"zh-Hans", @"en-US", @"zh-Hant", @"ja-JP", @"ko-KR" ]) {
        add_if_supported(fallback);
    }
    return ordered;
}

static CGImageRef maybe_upscale_small_image(CGImageRef image) {
    size_t width = CGImageGetWidth(image);
    size_t height = CGImageGetHeight(image);
    // Only apply exact 2x integer upscaling for genuinely small crops (e.g., small UI labels),
    // and cap dimensions/pixels so ultra-wide banners or tall scrolling strips are never bloated.
    BOOL is_small = width < 240 || height < 80;
    BOOL within_cap = width > 0 && height > 0 && width <= 2048 && height <= 2048 && (width * height <= 1024 * 1024);
    if (!is_small || !within_cap) {
        CGImageRetain(image);
        return image;
    }
    size_t target_w = width * 2;
    size_t target_h = height * 2;
    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    if (cs == NULL) {
        CGImageRetain(image);
        return image;
    }
    CGBitmapInfo bitmap_info = (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big;
    CGContextRef ctx = CGBitmapContextCreate(NULL, target_w, target_h, 8, 0, cs, bitmap_info);
    CGColorSpaceRelease(cs);
    if (ctx == NULL) {
        CGImageRetain(image);
        return image;
    }
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
    CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)target_w, (CGFloat)target_h), image);
    CGImageRef scaled = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    if (scaled == NULL) {
        CGImageRetain(image);
        return image;
    }
    return scaled;
}

static BOOL is_cjk_char(unichar ch) {
    return (ch >= 0x4E00 && ch <= 0x9FFF) ||
           (ch >= 0x3400 && ch <= 0x4DBF) ||
           (ch >= 0x3000 && ch <= 0x303F) ||
           (ch >= 0x3040 && ch <= 0x30FF) ||
           (ch >= 0xFF00 && ch <= 0xFFEF);
}

static NSString *join_same_row_segments(NSArray<NSDictionary *> *row) {
    NSMutableString *joined = [NSMutableString string];
    for (NSDictionary *seg in row) {
        NSString *piece = seg[@"text"];
        if (piece.length == 0) continue;
        if (joined.length > 0) {
            unichar prev = [joined characterAtIndex:joined.length - 1];
            unichar next = [piece characterAtIndex:0];
            BOOL both_cjk = is_cjk_char(prev) && is_cjk_char(next);
            BOOL already_spaced = prev == ' ' || prev == '\t' || next == ' ' || next == '\t';
            if (!both_cjk && !already_spaced) {
                [joined appendString:@" "];
            }
        }
        [joined appendString:piece];
    }
    return joined;
}

static NSArray<NSDictionary *> *merge_adjacent_same_row_lines(NSArray<NSDictionary *> *raw_lines) {
    if (raw_lines.count <= 1) {
        return raw_lines;
    }
    // Preserve Apple Vision's native block/column reading order (so multi-column
    // layouts are not interleaved), and only merge consecutive observations that
    // sit on the exact same visual row with a tight horizontal gap (e.g., inline
    // mixed-font or Chinese+English splits).
    NSMutableArray<NSMutableArray<NSDictionary *> *> *clusters = [NSMutableArray array];
    for (NSDictionary *seg in raw_lines) {
        if (clusters.count == 0) {
            [clusters addObject:[NSMutableArray arrayWithObject:seg]];
            continue;
        }
        NSMutableArray<NSDictionary *> *last_cluster = [clusters lastObject];
        NSDictionary *prev = [last_cluster lastObject];
        double py = [prev[@"y"] doubleValue];
        double ph = [prev[@"height"] doubleValue];
        double sy = [seg[@"y"] doubleValue];
        double sh = [seg[@"height"] doubleValue];
        double min_h = fmin(ph, sh);
        double max_h = fmax(ph, sh);
        double avg_h = (ph + sh) * 0.5;
        double overlap = fmin(py + ph, sy + sh) - fmax(py, sy);
        double prev_right = [prev[@"x"] doubleValue] + [prev[@"width"] doubleValue];
        double seg_x = [seg[@"x"] doubleValue];
        double gap = seg_x - prev_right;

        BOOL same_row = (overlap >= min_h * 0.55) && (max_h <= min_h * 1.8);
        BOOL tight_gap = (gap >= -avg_h * 0.3) && (gap <= fmax(avg_h * 1.0, 12.0));
        if (same_row && tight_gap) {
            [last_cluster addObject:seg];
        } else {
            [clusters addObject:[NSMutableArray arrayWithObject:seg]];
        }
    }

    NSMutableArray<NSDictionary *> *merged = [NSMutableArray arrayWithCapacity:clusters.count];
    for (NSArray<NSDictionary *> *cluster in clusters) {
        if (cluster.count == 1) {
            [merged addObject:cluster[0]];
            continue;
        }
        double min_x = INFINITY, min_y = INFINITY, max_x = -INFINITY, max_y = -INFINITY;
        double conf_sum = 0.0;
        for (NSDictionary *seg in cluster) {
            double sx = [seg[@"x"] doubleValue];
            double sy = [seg[@"y"] doubleValue];
            double sw = [seg[@"width"] doubleValue];
            double sh = [seg[@"height"] doubleValue];
            if (sx < min_x) min_x = sx;
            if (sy < min_y) min_y = sy;
            if (sx + sw > max_x) max_x = sx + sw;
            if (sy + sh > max_y) max_y = sy + sh;
            conf_sum += [seg[@"confidence"] doubleValue];
        }
        [merged addObject:@{
            @"x": @(min_x),
            @"y": @(min_y),
            @"width": @(fmax(0.0, max_x - min_x)),
            @"height": @(fmax(0.0, max_y - min_y)),
            @"text": join_same_row_segments(cluster),
            @"confidence": @(conf_sum / (double)cluster.count),
        }];
    }
    return merged;
}

static const char *recognize(const unsigned char *bytes, size_t length, const char *language, int *status)
    API_AVAILABLE(macos(10.15)) {
    if (bytes == NULL || length == 0) {
        return NULL;
    }
    @autoreleasepool {
        NSData *image_data = [NSData dataWithBytes:bytes length:length];
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)image_data, NULL);
        if (source == NULL) {
            return NULL;
        }
        CGImageRef orig_image = CGImageSourceCreateImageAtIndex(source, 0, NULL);
        CFRelease(source);
        if (orig_image == NULL) {
            return NULL;
        }

        size_t width = CGImageGetWidth(orig_image);
        size_t height = CGImageGetHeight(orig_image);
        CGImageRef ocr_image = maybe_upscale_small_image(orig_image);
        CFRelease(orig_image);

        VNImageRequestHandler *handler =
            [[VNImageRequestHandler alloc] initWithCGImage:ocr_image options:@{}];
        CFRelease(ocr_image);

        VNRecognizeTextRequest *text_request = [[VNRecognizeTextRequest alloc] init];
        text_request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        text_request.usesLanguageCorrection = YES;
        NSArray<NSString *> *supported = supported_languages_for_request(text_request);

        BOOL auto_language = language == NULL || strcmp(language, "auto") == 0;
        if (@available(macOS 13.0, *)) {
            text_request.automaticallyDetectsLanguage = auto_language;
        }
        if (auto_language) {
            NSArray<NSString *> *auto_langs = build_auto_languages(supported);
            if (auto_langs.count > 0) {
                text_request.recognitionLanguages = auto_langs;
            }
        } else {
            NSString *requested = [NSString stringWithUTF8String:language];
            if (requested == nil || ![supported containsObject:requested]) {
                *status = 1;
                return NULL;
            }
            if (![requested isEqualToString:@"en-US"] && [supported containsObject:@"en-US"]) {
                text_request.recognitionLanguages = @[ requested, @"en-US" ];
            } else {
                text_request.recognitionLanguages = @[ requested ];
            }
        }

        VNDetectBarcodesRequest *barcode_request = [[VNDetectBarcodesRequest alloc] init];
        NSError *error = nil;
        if (![handler performRequests:@[ text_request, barcode_request ] error:&error]) {
            return NULL;
        }

        NSMutableArray<NSDictionary *> *raw_lines = [NSMutableArray array];
        for (VNRecognizedTextObservation *observation in text_request.results) {
            VNRecognizedText *candidate = [[observation topCandidates:1] firstObject];
            if (candidate == nil || candidate.string.length == 0) {
                continue;
            }
            NSMutableDictionary *line = [box_json(observation.boundingBox, width, height) mutableCopy];
            line[@"text"] = candidate.string;
            line[@"confidence"] = @(candidate.confidence);
            [raw_lines addObject:line];
        }

        NSArray<NSDictionary *> *lines = merge_adjacent_same_row_lines(raw_lines);
        NSMutableArray<NSString *> *text_parts = [NSMutableArray arrayWithCapacity:lines.count];
        for (NSDictionary *line in lines) {
            [text_parts addObject:line[@"text"]];
        }

        NSMutableArray *barcodes = [NSMutableArray array];
        for (VNBarcodeObservation *observation in barcode_request.results) {
            NSString *payload = observation.payloadStringValue;
            if (payload.length == 0) {
                continue;
            }
            NSMutableDictionary *barcode = [box_json(observation.boundingBox, width, height) mutableCopy];
            barcode[@"text"] = payload;
            barcode[@"symbology"] = observation.symbology ?: @"";
            [barcodes addObject:barcode];
        }

        NSDictionary *result = @{
            @"width": @(width),
            @"height": @(height),
            @"text": [text_parts componentsJoinedByString:@"\n"],
            @"lines": lines,
            @"barcodes": barcodes,
        };
        return copy_utf8_json(result);
    }
}

const char *snapshoot_vision_ocr(const unsigned char *bytes, size_t length, const char *language, int *status) {
    *status = 0;
    if (@available(macOS 10.15, *)) {
        return recognize(bytes, length, language, status);
    }
    return NULL;
}

void snapshoot_vision_ocr_free(char *value) {
    if (value != NULL) {
        free(value);
    }
}
