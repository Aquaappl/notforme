// Wine の中で動く検証用プログラム。引数の命令を順に実行し、結果を D:\probe-out.txt に UTF-8 で書く。
// 仮想ドライブが「ゲームから見て」正しく動くかを、Windows の API だけを使って確かめる。
//
//   info                          コードページ、作業フォルダ、受け取った引数
//   list <フォルダ>               下位のすべてのファイル名とサイズ
//   read <パス> <位置> <長さ>     読み込んだ長さと CRC-32
//   ansi <パス>                   ANSI 版 API（CreateFileA）で開けるか
//   write <パス> <位置> <文字列>  既存ファイルを読み書きで開き、書き換えて読み戻す
//   create <パス> <文字列>        新しいファイルを作る
//   truncate <パス> <長さ>
//   load <DLL>                    任意の DLL を読み込む。失敗しても続ける
//   crash                         不正なアドレスを読んで異常終了する
//   window                        ウィンドウを開き、入力を D:\probe-events.txt に記録する
//                                 （空白キーで plugin.dll の読み込み、Esc で異常終了）
//   notepad                       Wine 付属のメモ帳を開き、本文・選択範囲・カーソル・メニューの変化を
//                                 D:\probe-notepad.txt に記録する（メモ帳を閉じるまで続ける）
//   exit <コード>
#include <windows.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>

static HANDLE out = INVALID_HANDLE_VALUE, events = INVALID_HANDLE_VALUE;

static void line_to(HANDLE file, const wchar_t *format, va_list values) {
    static wchar_t wide[4096];
    static char bytes[16384];
    DWORD written;
    _vsnwprintf(wide, 4095, format, values);
    int length = WideCharToMultiByte(CP_UTF8, 0, wide, -1, bytes, sizeof bytes - 1, 0, 0);
    bytes[length - 1] = '\n';
    WriteFile(file, bytes, length, &written, 0);
}
static void put(const wchar_t *format, ...) { va_list v; va_start(v, format); line_to(out, format, v); va_end(v); }
static void event(const wchar_t *format, ...) { va_list v; va_start(v, format); line_to(events, format, v); va_end(v); }

static unsigned crc32(unsigned crc, const unsigned char *data, DWORD length) {
    crc = ~crc;
    while (length--) {
        crc ^= *data++;
        for (int k = 0; k < 8; k++) crc = crc & 1 ? (crc >> 1) ^ 0xedb88320u : crc >> 1;
    }
    return ~crc;
}

static void list(const wchar_t *dir) {
    wchar_t pattern[1024], path[1024];
    WIN32_FIND_DATAW found;
    _snwprintf(pattern, 1023, L"%ls\\*", dir);
    HANDLE search = FindFirstFileW(pattern, &found);
    if (search == INVALID_HANDLE_VALUE) return;
    do {
        if (!wcscmp(found.cFileName, L".") || !wcscmp(found.cFileName, L"..")) continue;
        _snwprintf(path, 1023, L"%ls\\%ls", dir, found.cFileName);
        if (found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) list(path);
        else put(L"file %I64u %ls", ((ULONGLONG)found.nFileSizeHigh << 32) | found.nFileSizeLow, path);
    } while (FindNextFileW(search, &found));
    FindClose(search);
}

static void read_range(const wchar_t *path, const wchar_t *offset, const wchar_t *length) {
    static unsigned char buffer[65536];
    LARGE_INTEGER at, size;
    HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, 0, OPEN_EXISTING, 0, 0);
    if (file == INVALID_HANDLE_VALUE) { put(L"read error=%lu", GetLastError()); return; }
    at.QuadPart = _wcstoui64(offset, 0, 10);
    GetFileSizeEx(file, &size);
    if (!SetFilePointerEx(file, at, 0, FILE_BEGIN)) { put(L"read seek error=%lu", GetLastError()); CloseHandle(file); return; }
    DWORD want = wcstoul(length, 0, 10), total = 0, count = 0;
    unsigned crc = 0;
    while (total < want) {
        if (!ReadFile(file, buffer, min(want - total, (DWORD)sizeof buffer), &count, 0)) { put(L"read error=%lu after=%lu", GetLastError(), total); break; }
        if (!count) break;
        crc = crc32(crc, buffer, count);
        total += count;
    }
    put(L"read offset=%ls size=%I64d count=%lu crc=%08x", offset, size.QuadPart, total, crc);
    CloseHandle(file);
}

static void open_ansi(const wchar_t *path) {
    char narrow[1024], bytes[64] = {0};
    BOOL lossy = FALSE;
    DWORD count = 0;
    WideCharToMultiByte(CP_ACP, 0, path, -1, narrow, sizeof narrow, 0, &lossy);
    HANDLE file = CreateFileA(narrow, GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, 0, 0);
    if (file == INVALID_HANDLE_VALUE) { put(L"ansi lossy=%d error=%lu", lossy, GetLastError()); return; }
    ReadFile(file, bytes, sizeof bytes - 1, &count, 0);
    put(L"ansi lossy=%d count=%lu", lossy, count);
    CloseHandle(file);
}

static void write_text(const wchar_t *path, const wchar_t *offset, const wchar_t *text, DWORD disposition) {
    char bytes[1024], back[1024] = {0};
    DWORD count = 0, length = WideCharToMultiByte(CP_UTF8, 0, text, -1, bytes, sizeof bytes, 0, 0) - 1;
    LARGE_INTEGER at, size;
    at.QuadPart = _wcstoui64(offset, 0, 10);
    HANDLE file = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, 0, 0, disposition, 0, 0);
    if (file == INVALID_HANDLE_VALUE) { put(L"write error=%lu", GetLastError()); return; }
    SetFilePointerEx(file, at, 0, FILE_BEGIN);
    if (!WriteFile(file, bytes, length, &count, 0)) { put(L"write error=%lu", GetLastError()); CloseHandle(file); return; }
    CloseHandle(file);
    file = CreateFileW(path, GENERIC_READ, 0, 0, OPEN_EXISTING, 0, 0);
    SetFilePointerEx(file, at, 0, FILE_BEGIN);
    ReadFile(file, back, length, &count, 0);
    GetFileSizeEx(file, &size);
    put(L"write same=%d size=%I64d", count == length && !memcmp(bytes, back, length), size.QuadPart);
    CloseHandle(file);
}

static void truncate_file(const wchar_t *path, const wchar_t *length) {
    LARGE_INTEGER at, size = {0};
    at.QuadPart = _wcstoui64(length, 0, 10);
    HANDLE file = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, 0, 0, OPEN_EXISTING, 0, 0);
    if (file == INVALID_HANDLE_VALUE) { put(L"truncate error=%lu", GetLastError()); return; }
    SetFilePointerEx(file, at, 0, FILE_BEGIN);
    BOOL ok = SetEndOfFile(file);
    GetFileSizeEx(file, &size);
    put(L"truncate ok=%d size=%I64d", ok, size.QuadPart);
    CloseHandle(file);
}

static void load(const wchar_t *path, void (*report)(const wchar_t *, ...)) {
    HMODULE module = LoadLibraryW(path);
    report(L"load ok=%d error=%lu", module != 0, module ? 0 : GetLastError());
}

static void crash(void) { *(volatile int *)0x10 = 1; }

static LRESULT CALLBACK procedure(HWND window, UINT message, WPARAM w, LPARAM l) {
    switch (message) {
    case WM_KEYDOWN:
        event(L"keydown %u", (unsigned)w);
        if (w == VK_SPACE) load(L"D:\\plugin.dll", event);
        if (w == VK_ESCAPE) crash();
        break;
    case WM_KEYUP: event(L"keyup %u", (unsigned)w); break;
    case WM_LBUTTONDOWN: event(L"ldown %d %d", (short)LOWORD(l), (short)HIWORD(l)); break;
    case WM_LBUTTONUP: event(L"lup"); break;
    case WM_RBUTTONDOWN: event(L"rdown"); break;
    case WM_RBUTTONUP: event(L"rup"); break;
    case WM_PAINT: {
        PAINTSTRUCT paint;
        RECT area;
        HDC dc = BeginPaint(window, &paint);
        // 実在の作品と同じように、Windows の日本語書体名を指定して描く
        HFONT font = CreateFontW(-28, 0, 0, 0, 400, 0, 0, 0, SHIFTJIS_CHARSET, 0, 0, 0, 0, L"ＭＳ ゴシック");
        SelectObject(dc, font);
        GetClientRect(window, &area);
        SetBkMode(dc, TRANSPARENT);
        SetTextColor(dc, RGB(120, 20, 60));
        DrawTextW(dc, L"検証用の画面です。\n「日本語の表示」ｶﾅ ABC 123", -1, &area, DT_CENTER | DT_WORDBREAK);
        EndPaint(window, &paint);
        DeleteObject(font);
        break;
    }
    case WM_DESTROY: PostQuitMessage(0); break;
    default: return DefWindowProcW(window, message, w, l);
    }
    return 0;
}

static void show_window(HINSTANCE instance) {
    WNDCLASSW type = {0};
    MSG message;
    events = CreateFileW(L"D:\\probe-events.txt", GENERIC_WRITE, FILE_SHARE_READ, 0, CREATE_ALWAYS, 0, 0);
    type.lpfnWndProc = procedure;
    type.hInstance = instance;
    type.hCursor = LoadCursor(0, IDC_ARROW);
    type.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    type.lpszClassName = L"probe";
    RegisterClassW(&type);
    HWND window = CreateWindowW(L"probe", L"検証", WS_POPUP | WS_VISIBLE, 0, 0, 800, 600, 0, 0, instance, 0);
    SetForegroundWindow(window);
    SetFocus(window);
    event(L"ready");
    while (GetMessageW(&message, 0, 0, 0) > 0) { TranslateMessage(&message); DispatchMessageW(&message); }
}

static BOOL CALLBACK find_menu(HWND window, LPARAM found) {
    wchar_t name[16];
    if (IsWindowVisible(window) && GetClassNameW(window, name, 16) && !wcscmp(name, L"#32768")) *(HWND *)found = window;
    return TRUE;
}

static void watch_notepad(void) {
    static wchar_t text[2048], state[2400], last[2400];
    wchar_t command[] = L"notepad.exe";
    STARTUPINFOW startup = { .cb = sizeof startup };
    PROCESS_INFORMATION process;
    events = CreateFileW(L"D:\\probe-notepad.txt", GENERIC_WRITE, FILE_SHARE_READ, 0, CREATE_ALWAYS, 0, 0);
    if (!CreateProcessW(0, command, 0, 0, FALSE, 0, 0, 0, &startup, &process)) { event(L"error=%lu", GetLastError()); return; }
    while (WaitForSingleObject(process.hProcess, 200) == WAIT_TIMEOUT) {
        HWND window = FindWindowW(L"Notepad", 0), edit = window ? GetWindow(window, GW_CHILD) : 0, menu = 0;
        RECT place = {0}, item = {0};
        POINT cursor = {0};
        DWORD from = 0, to = 0;
        if (!edit) continue;
        while (edit && !IsWindowVisible(edit)) edit = GetWindow(edit, GW_HWNDNEXT);
        SendMessageW(edit, WM_GETTEXT, 2048, (LPARAM)text);
        SendMessageW(edit, EM_GETSEL, (WPARAM)&from, (LPARAM)&to);
        GetCursorPos(&cursor);
        GetWindowRect(edit, &place);
        EnumWindows(find_menu, (LPARAM)&menu);
        if (menu) GetWindowRect(menu, &item);
        // 文字列は最後に置き、改行を ¶ に置き換えて 1 行にする
        for (wchar_t *c = text; *c; c++) if (*c == L'\r' || *c == L'\n') *c = L'\x00b6';
        _snwprintf(state, 2399, L"edit=%ld,%ld,%ld,%ld menu=%ld,%ld,%ld,%ld cursor=%ld,%ld select=%lu,%lu text=%ls",
            place.left, place.top, place.right, place.bottom, item.left, item.top, item.right, item.bottom, cursor.x, cursor.y, from, to, text);
        if (wcscmp(state, last)) { event(L"%ls", state); wcscpy(last, state); }
    }
    event(L"closed");
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, LPWSTR command, int show) {
    int count, code = 0;
    wchar_t directory[1024];
    LPWSTR *args = CommandLineToArgvW(GetCommandLineW(), &count);
    out = CreateFileW(L"D:\\probe-out.txt", GENERIC_WRITE, FILE_SHARE_READ, 0, CREATE_ALWAYS, 0, 0);
#define NEXT (i + 1 < count ? args[++i] : L"")
    for (int i = 1; i < count; i++) {
        const wchar_t *name = args[i], *a, *b, *c;
        if (!wcscmp(name, L"info")) {
            GetCurrentDirectoryW(1024, directory);
            put(L"info acp=%u oem=%u", GetACP(), GetOEMCP());
            put(L"cwd %ls", directory);
            for (int k = 0; k < count; k++) put(L"arg %ls", args[k]);
        } else if (!wcscmp(name, L"list")) list(NEXT);
        else if (!wcscmp(name, L"read")) { a = NEXT; b = NEXT; c = NEXT; read_range(a, b, c); }
        else if (!wcscmp(name, L"ansi")) open_ansi(NEXT);
        else if (!wcscmp(name, L"write")) { a = NEXT; b = NEXT; c = NEXT; write_text(a, b, c, OPEN_EXISTING); }
        else if (!wcscmp(name, L"create")) { a = NEXT; b = NEXT; write_text(a, L"0", b, CREATE_NEW); }
        else if (!wcscmp(name, L"truncate")) { a = NEXT; b = NEXT; truncate_file(a, b); }
        else if (!wcscmp(name, L"load")) load(NEXT, put);
        else if (!wcscmp(name, L"crash")) crash();
        else if (!wcscmp(name, L"window")) { put(L"done"); show_window(instance); }
        else if (!wcscmp(name, L"notepad")) { put(L"done"); watch_notepad(); }
        else if (!wcscmp(name, L"exit")) code = _wtoi(NEXT);
        else if (!wcscmp(name, L"--")) break;
    }
    put(L"done");
    CloseHandle(out);
    return code;
}
