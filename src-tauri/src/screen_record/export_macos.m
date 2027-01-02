#import <AVFoundation/AVFoundation.h>
#import <ImageIO/ImageIO.h>
#include <math.h>

// Resolve the requested grid to real samples. Even zero tolerance can return
// the frame that spans a cut, whose presentation time is before the selection.
static NSArray<NSValue *> *SRClipSamples(AVAsset *asset, CMTime start, CMTime end) {
    __block AVAssetTrack *track = nil;
    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    [asset loadTracksWithMediaType:AVMediaTypeVideo completionHandler:^(NSArray<AVAssetTrack *> *tracks, NSError *error) {
        track = tracks.firstObject;
        dispatch_semaphore_signal(ready);
    }];
    if (dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 15LL * NSEC_PER_SEC)) || !track) return nil;

    AVAssetReader *reader = [[AVAssetReader alloc] initWithAsset:asset error:nil];
    // A compressed H.264 sample can straddle the edit boundary or be listed
    // in decode order. Request decoded frames and retain their original PTS.
    NSDictionary *decode = @{(id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA)};
    AVAssetReaderTrackOutput *output = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:track outputSettings:decode];
    output.alwaysCopiesSampleData = NO;
    if (![reader canAddOutput:output]) return nil;
    [reader addOutput:output];
    // A precise reader cut can trim the first sample or shift its timestamp
    // to the start. Decode across both boundaries, then apply [start, end).
    CMTime margin = CMTimeMake(1, 1);
    CMTime readStart = CMTimeMaximum(kCMTimeZero, CMTimeSubtract(start, margin));
    CMTime readEnd = CMTimeMinimum(asset.duration, CMTimeAdd(end, margin));
    reader.timeRange = CMTimeRangeFromTimeToTime(readStart, readEnd);
    if (![reader startReading]) return nil;
    NSMutableArray<NSValue *> *samples = [NSMutableArray array];
    CMSampleBufferRef sample;
    while ((sample = [output copyNextSampleBuffer])) {
        CMTime pts = CMSampleBufferGetPresentationTimeStamp(sample);
        if (CMTIME_IS_NUMERIC(pts) && CMTimeCompare(pts, start) >= 0 && CMTimeCompare(pts, end) < 0)
            [samples addObject:[NSValue valueWithCMTime:pts]];
        CFRelease(sample);
    }
    if (reader.status != AVAssetReaderStatusCompleted || !samples.count) return nil;
    // Sample the presentation timeline in chronological order.
    [samples sortUsingComparator:^NSComparisonResult(NSValue *a, NSValue *b) {
        return (NSComparisonResult)CMTimeCompare(a.CMTimeValue, b.CMTimeValue);
    }];
    return samples;
}

// This worker only decodes an already saved movie. It never starts a capture session.
int sr_export_movie(const char *source, const char *output, int mode, uint64_t from, uint64_t to) {
    @autoreleasepool {
        NSURL *input = [NSURL fileURLWithPath:[NSString stringWithUTF8String:source]];
        NSURL *target = [NSURL fileURLWithPath:[NSString stringWithUTF8String:output]];
        AVURLAsset *asset = [AVURLAsset URLAssetWithURL:input options:nil];
        double duration = CMTimeGetSeconds(asset.duration);
        if (!isfinite(duration) || duration <= 0 || from >= duration * 1000) return 1;
        CMTime start = CMTimeMake(from, 1000);
        CMTime end = CMTimeMinimum(CMTimeMake(to, 1000), asset.duration);
        if (mode == 1) {
            AVAssetExportSession *session = [AVAssetExportSession exportSessionWithAsset:asset
                presetName:AVAssetExportPresetHighestQuality];
            if (!session || ![session.supportedFileTypes containsObject:AVFileTypeMPEG4]) return 1;
            session.outputURL = target;
            session.outputFileType = AVFileTypeMPEG4;
            session.timeRange = CMTimeRangeFromTimeToTime(start, end);
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            [session exportAsynchronouslyWithCompletionHandler:^{ dispatch_semaphore_signal(done); }];
            if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 600LL * NSEC_PER_SEC))) {
                [session cancelExport];
                return 1;
            }
            return session.status == AVAssetExportSessionStatusCompleted ? 0 : 1;
        }

        BOOL gif = mode == 2;
        BOOL webp = mode == 3;
        BOOL animated = gif || webp;
        AVAssetImageGenerator *generator = [AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
        generator.appliesPreferredTrackTransform = YES;
        generator.maximumSize = animated ? CGSizeMake(640, 640) : CGSizeMake(240, 160);
        // Never let the first animated sample select a preceding keyframe.
        generator.requestedTimeToleranceBefore = kCMTimeZero;
        generator.requestedTimeToleranceAfter = animated ? kCMTimeZero : CMTimeMake(100, 1000);
        if (animated && CMTimeCompare(start, end) >= 0) return 1;
        size_t count = animated ? (size_t)CMTimeConvertScale(CMTimeSubtract(end, start), 10,
            kCMTimeRoundingMethod_RoundTowardPositiveInfinity).value : 1;
        if (count == 0 || count > 150) return 1;
        NSArray<NSValue *> *samples = animated ? SRClipSamples(asset, start, end) : nil;
        if (animated && !samples.count) return 1;
        NSUInteger cursor = 0;
        CFStringRef uti = gif ? CFSTR("com.compuserve.gif") : (webp ? CFSTR("org.webmproject.webp") : CFSTR("public.png"));
        CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)target, uti, count, NULL);
        if (!dest) return 1;
        if (gif) {
            NSDictionary *settings = @{(id)kCGImagePropertyGIFDictionary: @{(id)kCGImagePropertyGIFLoopCount: @0}};
            CGImageDestinationSetProperties(dest, (__bridge CFDictionaryRef)settings);
        } else if (webp) {
            NSDictionary *settings = @{@"{WebP}": @{@"LoopCount": @0}};
            CGImageDestinationSetProperties(dest, (__bridge CFDictionaryRef)settings);
        }
        // Delays use centiseconds. Round the total once and reserve at least
        // two ticks for the final frame so a tiny remainder does not add 100 ms.
        int64_t remaining = animated ? MAX(2, CMTimeConvertScale(CMTimeSubtract(end, start), 100,
            kCMTimeRoundingMethod_RoundHalfAwayFromZero).value) : 0;
        for (size_t i = 0; i < count; ++i) {
            @autoreleasepool {
                CMTime time = CMTimeAdd(start, CMTimeMake(i, 10));
                if (animated) {
                    // Hold the last eligible sample until the next one is presented.
                    while (cursor + 1 < samples.count && CMTimeCompare(samples[cursor + 1].CMTimeValue, time) <= 0) cursor++;
                    time = samples[cursor].CMTimeValue;
                }
                // Decode one frame at a time so a long clip never buffers every raw image.
                dispatch_semaphore_t decoded = dispatch_semaphore_create(0);
                __block id retainedFrame = nil;
                [generator generateCGImagesAsynchronouslyForTimes:@[[NSValue valueWithCMTime:time]]
                    completionHandler:^(CMTime requested, CGImageRef image, CMTime actual,
                                        AVAssetImageGeneratorResult result, NSError *error) {
                        // The decoder may round a request to a sample boundary. Check its
                        // actual presentation timestamp, not only the requested timestamp.
                        if (result == AVAssetImageGeneratorSucceeded && image &&
                            (!animated || (CMTIME_IS_NUMERIC(actual) && CMTimeCompare(actual, start) >= 0 &&
                                           CMTimeCompare(actual, end) < 0))) {
                            retainedFrame = (__bridge id)image;
                        }
                        dispatch_semaphore_signal(decoded);
                    }];
                if (dispatch_semaphore_wait(decoded, dispatch_time(DISPATCH_TIME_NOW, 15LL * NSEC_PER_SEC)) || !retainedFrame) {
                    [generator cancelAllCGImageGeneration];
                    CFRelease(dest);
                    return 1;
                }
                NSDictionary *timing = nil;
                if (animated) {
                    int64_t reserve = 2 * (int64_t)(count - i - 1);
                    int64_t ticks = MIN(10, remaining - reserve);
                    remaining -= ticks;
                    if (gif) {
                        timing = @{(id)kCGImagePropertyGIFDictionary: @{(id)kCGImagePropertyGIFDelayTime: @(ticks / 100.0)}};
                    } else {
                        timing = @{@"{WebP}": @{@"DelayTime": @(ticks / 100.0)}};
                    }
                }
                CGImageDestinationAddImage(dest, (__bridge CGImageRef)retainedFrame,
                    (__bridge CFDictionaryRef)timing);
            }
        }
        BOOL success = CGImageDestinationFinalize(dest);
        CFRelease(dest);
        return success ? 0 : 1;
    }
}
