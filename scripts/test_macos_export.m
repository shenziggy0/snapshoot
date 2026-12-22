// Offline fixture: encode generated pixels, without a screen, camera, microphone or window.
#import <AVFoundation/AVFoundation.h>
#import <ImageIO/ImageIO.h>
#include <assert.h>
#include <unistd.h>

extern int sr_export_movie(const char *, const char *, int, uint64_t, uint64_t);

static void generate(NSURL *url, BOOL singleBlue) {
    NSError *error = nil;
    AVAssetWriter *writer = [AVAssetWriter assetWriterWithURL:url fileType:AVFileTypeMPEG4 error:&error];
    assert(writer);
    NSDictionary *settings = @{ AVVideoCodecKey: AVVideoCodecTypeH264, AVVideoWidthKey: @160, AVVideoHeightKey: @96 };
    AVAssetWriterInput *input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:settings];
    NSDictionary *attrs = @{ (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
        (id)kCVPixelBufferWidthKey: @160, (id)kCVPixelBufferHeightKey: @96 };
    AVAssetWriterInputPixelBufferAdaptor *adaptor = [AVAssetWriterInputPixelBufferAdaptor
        assetWriterInputPixelBufferAdaptorWithAssetWriterInput:input sourcePixelBufferAttributes:attrs];
    [writer addInput:input];
    assert([writer startWriting]);
    [writer startSessionAtSourceTime:kCMTimeZero];
    for (int i = 0; i < (singleBlue ? 60 : 510); i++) {
        for (int j = 0; j < 500 && !input.readyForMoreMediaData; j++) usleep(10000);
        assert(input.readyForMoreMediaData);
        CVPixelBufferRef pixel = NULL;
        assert(CVPixelBufferPoolCreatePixelBuffer(NULL, adaptor.pixelBufferPool, &pixel) == kCVReturnSuccess);
        CVPixelBufferLockBaseAddress(pixel, 0);
        for (size_t row = 0; row < 96; row++) {
            uint8_t *p = CVPixelBufferGetBaseAddress(pixel) + row * CVPixelBufferGetBytesPerRow(pixel);
            for (int x = 0; x < 160; x++) {
                // Frame 30 at 1.000s is red and lies strictly before the 1.001s cut.
                *p++ = (singleBlue ? i == 30 : (i > 30 && i < 45)) ? 245 : 0;
                *p++ = (singleBlue ? i > 30 : i >= 45) ? 245 : 0;
                *p++ = (singleBlue ? i < 30 : i <= 30) ? 245 : 0;
                *p++ = 255;
            }
        }
        CVPixelBufferUnlockBaseAddress(pixel, 0);
        assert([adaptor appendPixelBuffer:pixel withPresentationTime:CMTimeMake(i, 30)]);
        CVPixelBufferRelease(pixel);
    }
    [input markAsFinished];
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(done); }];
    assert(!dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 30LL*NSEC_PER_SEC)));
    assert(writer.status == AVAssetWriterStatusCompleted);
}

static void assertBlueClip(NSURL *source, NSURL *dir) {
    NSURL *target = [dir URLByAppendingPathComponent:@"boundary.gif"];
    assert(sr_export_movie(source.fileSystemRepresentation, target.fileSystemRepresentation, 2, 1001, 1500) == 0);
    CGImageSourceRef gif = CGImageSourceCreateWithURL((__bridge CFURLRef)target, NULL);
    assert(gif && CGImageSourceGetCount(gif) == 5);
    for (size_t i = 0; i < 5; ++i) {
        CGImageRef frame = CGImageSourceCreateImageAtIndex(gif, i, NULL);
        assert(frame);
        uint8_t rgba[4] = {0};
        CGColorSpaceRef color = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef ctx = CGBitmapContextCreate(rgba, 1, 1, 8, 4, color, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        assert(ctx);
        CGContextDrawImage(ctx, CGRectMake(0,0,1,1), frame);
        assert(rgba[2] > 180 && rgba[0] < 60 && rgba[1] < 60);
        CGContextRelease(ctx);
        CGColorSpaceRelease(color);
        CGImageRelease(frame);
    }
    CFRelease(gif);
}

// A single blue frame starts exactly at 1 s. Adjacent frames are red and green.
static void testStartFrame(NSURL *dir) {
    NSURL *source = [dir URLByAppendingPathComponent:@"single-blue.mp4"];
    generate(source, YES);
    NSData *original = [NSData dataWithContentsOfURL:source];
    const struct { uint64_t from, to; size_t count; BOOL blueFirst; } clips[] = {
        {1000, 1033, 1, YES}, {1000, 1034, 1, YES}, {1000, 1100, 1, YES},
        {1000, 1900, 9, YES}, {1001, 1100, 1, NO}, {1000, 1001, 1, YES},
        {999, 1001, 1, YES}, {1033, 1034, 1, NO}
    };
    int failures = 0;
    for (size_t n = 0; n < sizeof(clips)/sizeof(*clips); n++) {
        NSURL *target = [dir URLByAppendingPathComponent:[NSString stringWithFormat:@"cut-%zu.gif", n]];
        int result = sr_export_movie(source.fileSystemRepresentation, target.fileSystemRepresentation, 2, clips[n].from, clips[n].to);
        CGImageSourceRef gif = result == 0 ? CGImageSourceCreateWithURL((__bridge CFURLRef)target, NULL) : NULL;
        BOOL ok = gif && CGImageSourceGetCount(gif) == clips[n].count;
        for (size_t i = 0; ok && i < clips[n].count; i++) {
            CGImageRef frame = CGImageSourceCreateImageAtIndex(gif, i, NULL);
            assert(frame);
            uint8_t rgba[4] = {0};
            CGColorSpaceRef color = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
            CGContextRef ctx = CGBitmapContextCreate(rgba, 1, 1, 8, 4, color, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
            assert(ctx);
            CGContextDrawImage(ctx, CGRectMake(0,0,1,1), frame);
            BOOL blue = clips[n].blueFirst && i == 0;
            // Classify by channel dominance: H.264 colour conversion can add a red
            // component to saturated green even when the source has none.
            int expected = blue ? 2 : 1;
            ok = rgba[3] == 255 && rgba[expected] > 180 &&
                rgba[expected] - MAX(rgba[0], rgba[3 - expected]) > 140;
            CGContextRelease(ctx);
            CGColorSpaceRelease(color);
            CGImageRelease(frame);
        }
        if (gif) CFRelease(gif);
        if (!ok) {
            failures++;
            fprintf(stderr, "FAIL %llu..%llu ms: %s\n", clips[n].from, clips[n].to, result ? "export failed" : "frame count or color");
        }
    }
    assert([original isEqualToData:[NSData dataWithContentsOfURL:source]]);
    assert(!failures);
}

static void assertLength(NSURL *source, NSURL *dir, uint64_t start, uint64_t length, size_t count, long expectedTicks) {
    NSURL *out = [dir URLByAppendingPathComponent:[NSString stringWithFormat:@"duration-%llu.gif", length]];
    assert(sr_export_movie(source.fileSystemRepresentation, out.fileSystemRepresentation, 2, start, start + length) == 0);
    CGImageSourceRef gif = CGImageSourceCreateWithURL((__bridge CFURLRef)out, NULL);
    assert(gif && CGImageSourceGetCount(gif) == count);
    long ticks = 0;
    for (size_t i = 0; i < count; i++) {
        NSDictionary *props = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(gif, i, NULL));
        NSNumber *delay = props[(id)kCGImagePropertyGIFDictionary][(id)kCGImagePropertyGIFDelayTime];
        ticks += lround(delay.doubleValue * 100);
    }
    assert(ticks == expectedTicks);
    CFRelease(gif);
}

int main(void) {
    @autoreleasepool {
        NSURL *dir = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString]];
        assert([NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:NO attributes:nil error:nil]);
        NSURL *source = [dir URLByAppendingPathComponent:@"source.mp4"];
        generate(source, NO);
        NSData *original = [NSData dataWithContentsOfURL:source];
        NSArray *names = @[@"preview.png", @"clip.mp4", @"animation.gif"];
        for (int mode = 0; mode < 3; mode++) {
            NSURL *file = [dir URLByAppendingPathComponent:names[mode]];
            assert(sr_export_movie(source.fileSystemRepresentation, file.fileSystemRepresentation, mode,
                mode ? 400 : 0, mode ? 1400 : 0) == 0);
            if (mode == 1) {
                AVURLAsset *clip = [AVURLAsset assetWithURL:file];
                assert(fabs(CMTimeGetSeconds(clip.duration) - 1) < 0.06);
                NSURL *check = [dir URLByAppendingPathComponent:@"clip-preview.png"];
                assert(sr_export_movie(file.fileSystemRepresentation, check.fileSystemRepresentation, 0, 0, 0) == 0);
            } else {
                CGImageSourceRef image = CGImageSourceCreateWithURL((__bridge CFURLRef)file, NULL);
                assert(image && CGImageSourceGetCount(image) == (mode ? 10 : 1));
                CGImageRef first = CGImageSourceCreateImageAtIndex(image, 0, NULL);
                assert(first && CGImageGetWidth(first) == 160 && CGImageGetHeight(first) == 96);
                CGImageRelease(first);
                CFRelease(image);
            }
        }
        assertBlueClip(source, dir);
        testStartFrame(dir);
        assertLength(source, dir, 7000, 33, 1, 3);
        assertLength(source, dir, 7000, 1, 1, 2);
        assertLength(source, dir, 7000, 1001, 11, 100);
        assertLength(source, dir, 1000, 15000, 150, 1500);
        NSURL *over = [dir URLByAppendingPathComponent:@"over.gif"];
        assert(sr_export_movie(source.fileSystemRepresentation, over.fileSystemRepresentation, 2, 1000, 16001) != 0);
        // No sample is presented in this interval. Never substitute the red frame at 1.000.
        NSURL *empty = [dir URLByAppendingPathComponent:@"empty.gif"];
        assert(sr_export_movie(source.fileSystemRepresentation, empty.fileSystemRepresentation, 2, 1001, 1020) != 0);
        assert(![NSFileManager.defaultManager fileExistsAtPath:empty.path]);
        assert([original isEqualToData:[NSData dataWithContentsOfURL:source]]);
        [NSFileManager.defaultManager removeItemAtURL:dir error:nil];
        puts("PASS: PNG preview, MP4 range, 10-frame GIF, 5 blue-only boundary frames, 8 single-blue cuts, GIF timing and limits, unchanged original");
    }
}
