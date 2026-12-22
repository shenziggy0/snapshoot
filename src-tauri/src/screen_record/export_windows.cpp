// Windows 10+ SDK, C++/WinRT. This code reads saved files only.
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Graphics.Imaging.h>
#include <winrt/Windows.Media.Editing.h>
#include <winrt/Windows.Media.MediaProperties.h>
#include <winrt/Windows.Media.Transcoding.h>
#include <winrt/Windows.Storage.h>
#include <winrt/Windows.Storage.Streams.h>
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <string>

using namespace winrt;
using namespace Windows::Foundation;
using namespace Windows::Graphics::Imaging;
using namespace Windows::Media::Editing;
using namespace Windows::Media::MediaProperties;
using namespace Windows::Media::Transcoding;
using namespace Windows::Storage;
using namespace std::chrono;

namespace {
struct Apartment {
    Apartment() { init_apartment(apartment_type::multi_threaded); }
    ~Apartment() { uninit_apartment(); }
};

using Emit = int (*)(void*, uint32_t, uint32_t, const uint8_t*, size_t);

// WinRT storage APIs expect DOS/UNC paths, not Rust's canonical verbatim prefixes.
std::wstring storage_path(const wchar_t* input) {
    std::wstring path(input);
    if (path.compare(0, 8, L"\\\\?\\UNC\\") == 0) return L"\\\\" + path.substr(8);
    if (path.compare(0, 4, L"\\\\?\\") == 0) return path.substr(4);
    return path;
}

StorageFile new_output(const wchar_t* output) {
    auto path = storage_path(output);
    auto split = path.find_last_of(L"\\/");
    if (split == std::wstring::npos) throw hresult_invalid_argument();
    auto folder = StorageFolder::GetFolderFromPathAsync(path.substr(0, split)).get();
    return folder.CreateFileAsync(path.substr(split + 1), CreationCollisionOption::FailIfExists).get();
}

bool render_mp4(MediaComposition const& movie, const wchar_t* output) {
    auto file = new_output(output);
    auto profile = movie.CreateDefaultEncodingProfile();
    // Snapshoot records H.264/AAC MP4. Preserve the clip dimensions and its audio track.
    auto operation = movie.RenderToFileAsync(file, MediaTrimmingPreference::Precise, profile);
    return operation.get() == TranscodeFailureReason::None;
}
}

// mode 0: first frame, 1: MP4 range, 2: GIF samples. No exceptions cross the ABI.
// Emit copies each frame synchronously. Its context belongs to the calling Rust thread.
extern "C" int sr_export_windows(const wchar_t* input, const wchar_t* output, int mode,
    uint64_t from_ms, uint64_t to_ms, void* context, Emit emit) noexcept {
    try {
        if (!input || mode < 0 || mode > 2 || (mode == 1 ? !output : (!context || !emit))) return 1;
        if (mode != 0 && (from_ms >= to_ms || (mode == 2 && to_ms - from_ms > 15000))) return 1;
        Apartment apartment;
        auto file = StorageFile::GetFileFromPathAsync(storage_path(input)).get();
        auto clip = MediaClip::CreateFromFileAsync(file).get();
        const auto duration = clip.OriginalDuration();
        const auto start = TimeSpan(milliseconds(from_ms));
        const auto end = std::min(duration, TimeSpan(milliseconds(to_ms)));
        if (duration.count() <= 0 || (mode != 0 && start >= end)) return 1;
        MediaComposition movie;
        if (mode == 1) {
            clip.TrimTimeFromStart(start);
            clip.TrimTimeFromEnd(duration - end);
            movie.Clips().Append(clip);
            return render_mp4(movie, output) ? 0 : 1;
        }
        movie.Clips().Append(clip);
        auto props = clip.GetVideoEncodingProperties();
        if (!props.Width() || !props.Height()) return 1;
        const double scale = std::min({1.0, (mode == 0 ? 240.0 : 640.0) / props.Width(),
                                            (mode == 0 ? 160.0 : 640.0) / props.Height()});
        const auto width = std::max(1, static_cast<int>(props.Width() * scale));
        const auto height = std::max(1, static_cast<int>(props.Height() * scale));
        // Sample the original clip at explicit positions. Do not add the trim offset twice.
        for (TimeSpan pos = start; mode == 0 || pos < end; pos += milliseconds(100)) {
            auto stream = movie.GetThumbnailAsync(pos, width, height, VideoFramePrecision::NearestFrame).get();
            auto decoder = BitmapDecoder::CreateAsync(stream).get();
            auto pixels = decoder.GetPixelDataAsync(BitmapPixelFormat::Rgba8, BitmapAlphaMode::Ignore,
                BitmapTransform{}, ExifOrientationMode::IgnoreExifOrientation,
                ColorManagementMode::DoNotColorManage).get().DetachPixelData();
            if (!emit(context, decoder.PixelWidth(), decoder.PixelHeight(), pixels.data(), pixels.size())) return 1;
            if (mode == 0) break;
        }
        return 0;
    } catch (...) {
        return 1;
    }
}
