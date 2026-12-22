#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dwmapi.h>
#include <cwchar>

// Return only the executable stem, never a window title or full installation path.
// Negative means a hidden window; zero means an opaque unknown owner.
extern "C" int snapshoot_window_owner(HWND hwnd, wchar_t *out, unsigned capacity) {
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid == GetCurrentProcessId()) return 0;
    DWORD cloaked = 0;
    if (SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked)
        return -1;
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return 0;
    wchar_t path[1024];
    DWORD size = 1024;
    BOOL ok = QueryFullProcessImageNameW(process, 0, path, &size);
    CloseHandle(process);
    if (!ok || size >= 1024) return 0;
    path[size] = L'\0';
    auto base = std::wcsrchr(path, L'\\');
    auto name = base ? base + 1 : path;
    size_t length = std::wcslen(name);
    if (length > 4 && _wcsicmp(name + length - 4, L".exe") == 0) length -= 4;
    if (length >= capacity) return 0;
    std::wmemcpy(out, name, length);
    return static_cast<int>(length);
}
