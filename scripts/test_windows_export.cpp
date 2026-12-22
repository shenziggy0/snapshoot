// Run from an MSVC developer prompt. Uses generated colour clips, no camera, desktop or GUI.
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Media.Editing.h>
#include <winrt/Windows.Media.MediaProperties.h>
#include <winrt/Windows.Media.Transcoding.h>
#include <winrt/Windows.Storage.h>
#include <winrt/Windows.UI.h>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <cstdint>
#include <string>
#include <vector>

using namespace winrt;
using namespace Windows::Media::Editing;
using namespace Windows::Media::MediaProperties;
using namespace Windows::Media::Transcoding;
using namespace Windows::Storage;
using namespace std::chrono;
namespace fs = std::filesystem;

using Emit = int (*)(void*, uint32_t, uint32_t, const uint8_t*, size_t);
extern "C" int sr_export_windows(const wchar_t*, const wchar_t*, int, uint64_t, uint64_t, void*, Emit) noexcept;

static void check(bool condition, char const* description) {
    if (!condition) throw std::runtime_error(description);
}

struct Samples {
    unsigned count = 0;
    char sequence[11]{};
};

static int receive(void* context, uint32_t width, uint32_t height, uint8_t const* data, size_t len) {
    auto& samples = *static_cast<Samples*>(context);
    if (!width || !height || width > 640 || height > 640 || len != width * height * 4u || !data) return 0;
    const auto p = data + ((height / 2) * width + width / 2) * 4;
    if (samples.count >= 10) return 0;
    const bool red = p[0] > 180 && p[1] < 60 && p[2] < 60;
    const bool blue = p[2] > 180 && p[1] < 60 && p[0] < 60;
    if (!red && !blue) return 0;
    samples.sequence[samples.count++] = red ? 'R' : 'B';
    return 1;
}

static bool correct_sequence(Samples const& gif) {
    return gif.count == 10 && std::string(gif.sequence) == "RRRRRBBBBB";
}

static std::vector<char> bytes(fs::path const& file) {
    std::ifstream in(file, std::ios::binary);
    return std::vector<char>(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
}

static void run(fs::path const& root) {
    auto folder = StorageFolder::GetFolderFromPathAsync(root.wstring()).get();
    auto source = folder.CreateFileAsync(L"synthetic.mp4", CreationCollisionOption::FailIfExists).get();
    MediaComposition composition;
    composition.Clips().Append(MediaClip::CreateFromColor(Windows::UI::Color{255, 255, 0, 0}, seconds(1)));
    composition.Clips().Append(MediaClip::CreateFromColor(Windows::UI::Color{255, 0, 0, 255}, seconds(1)));
    auto profile = MediaEncodingProfile::CreateMp4(VideoEncodingQuality::Vga);
    check(composition.RenderToFileAsync(source, MediaTrimmingPreference::Precise, profile).get()
        == TranscodeFailureReason::None, "fixture generation");
    auto original = root / L"synthetic.mp4";
    auto input = bytes(original);
    check(!input.empty(), "empty fixture");
    auto clip = root / L"clip.mp4";
    Samples preview, gif, trimmed;
    check(!sr_export_windows(original.c_str(), nullptr, 0, 0, 0, &preview, receive)
        && preview.count == 1 && preview.sequence[0] == 'R', "preview");
    check(!sr_export_windows(original.c_str(), nullptr, 2, 550, 1550, &gif, receive)
        && correct_sequence(gif), "GIF frame sequence");
    check(!sr_export_windows(original.c_str(), clip.c_str(), 1, 1100, 1900, nullptr, nullptr), "trim");
    auto media = MediaClip::CreateFromFileAsync(StorageFile::GetFileFromPathAsync(clip.wstring()).get()).get();
    auto ms = duration_cast<milliseconds>(media.OriginalDuration()).count();
    check(ms >= 700 && ms <= 900, "clip duration");
    check(!sr_export_windows(clip.c_str(), nullptr, 0, 0, 0, &trimmed, receive)
        && trimmed.count == 1 && trimmed.sequence[0] == 'B', "trim starts in blue segment");
    check(input == bytes(original), "source changed");
}

int main() {
    fs::path root;
    try {
        init_apartment(apartment_type::multi_threaded);
        auto candidate = fs::temp_directory_path() / (L"Snapshoot-" + std::to_wstring(GetCurrentProcessId()) + L"-\u6d4b\u8bd5");
        check(fs::create_directory(candidate), "temporary test directory");
        root = candidate;
        run(root);
        fs::remove_all(root);
        std::cout << "PASS: preview, GIF sequence, MP4 duration and source preservation\n";
        return 0;
    } catch (hresult_error const& error) {
        std::wcerr << error.message().c_str() << std::endl;
    } catch (std::exception const& error) {
        std::cerr << error.what() << std::endl;
    }
    if (!root.empty()) {
        std::error_code ec;
        fs::remove_all(root, ec);
    }
    return 1;
}
