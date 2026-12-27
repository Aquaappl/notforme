// 端末の文字入力を、Wine の中のプログラムへ渡す補助プログラム。
//
// Boxedwine のキー入力は US 配列のキーだけを表し、日本語を送る手段がない。そこで、作品の起動役を
// 兼ねてこのプログラムを常駐させ、画面側が置いた文字列を SendInput（KEYEVENTF_UNICODE）で送る。
// 作品には、通常の文字入力と同じ WM_CHAR として届く。
//
//   novel-input.exe <作品の EXE> [引数...]
//
//   1. 作品を、受け取ったコマンドラインのまま起動する（作業フォルダと標準出力は引き継ぐ）
//   2. Scroll Lock が押されたら、同じ場所の text.bin を読み、前面のウィンドウへ送る
//      （送信の番号と文字数が 32 ビットずつ、続けて UTF-16LE の文字列）
//   3. 作品と、作品が起動したプログラムがすべて終わったら、自分も終わる
//
// 標準出力へは「novel-input: 」で始まる固定の文と数だけを書く。入力された文字は書かない。
// 送信の結果には、読んだ番号を添える。一度受け取った番号は、合図が重なっても二度と入力しない。
//   sent       すべて入力した
//   duplicate  同じ番号で、すでにすべて入力してある
//   no-window  送り先のウィンドウがなく、1 文字も入力していない
//   blocked    Windows が受け付けず、1 文字も入力していない
//   partial    途中までしか入力できなかった
// 失敗した番号をもう一度受け取ったときは、入力せずに、前と同じ結果を返す。
// 待機中は何も実行しない。CRT を使わず、読み込む DLL と起動時間を最小にしている。
#include <windows.h>

#define MAX_UNITS 1024
#define HOTKEY 1

static HANDLE job, port;

static void say(const char *text, DWORD value) {
    char line[80];
    int length = wsprintfA(line, "novel-input: %s %lu\n", text, value);
    DWORD written;
    WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), line, length, &written, 0);
}

/** 自分の名前を除いた、残りのコマンドライン。引用符の付け方も変えない。 */
static wchar_t *rest_of_command_line(void) {
    wchar_t *at = GetCommandLineW();
    BOOL quoted = FALSE;
    for (; *at && (quoted || (*at != ' ' && *at != '\t')); at++) if (*at == '"') quoted = !quoted;
    while (*at == ' ' || *at == '\t') at++;
    return at;
}

/** 自分と同じ場所にある text.bin のパス。 */
static void text_path(wchar_t *path) {
    DWORD length = GetModuleFileNameW(0, path, MAX_PATH);
    while (length && path[length - 1] != '\\') length--;
    lstrcpyW(path + length, L"text.bin");
}

static void send_text(const wchar_t *path) {
    static struct { DWORD id, units; wchar_t text[MAX_UNITS]; } request;
    static DWORD last;
    static const char *result;
    static INPUT keys[MAX_UNITS * 2];
    DWORD bytes = 0;
    HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, 0, OPEN_EXISTING, 0, 0);
    if (file == INVALID_HANDLE_VALUE) { say("unreadable", GetLastError()); return; }
    if (!ReadFile(file, &request, sizeof request, &bytes, 0)) bytes = 0;
    CloseHandle(file);
    // 物理キーボードの Scroll Lock や、取り消した送信の合図など、送る文字がないとき
    if (bytes <= 8 || !request.units || request.units > MAX_UNITS || bytes != 8 + request.units * sizeof(wchar_t)) return;
    UINT units = request.units, count = 0;
    if (request.id == last) { say(result, last); return; }
    last = request.id;
    if (!GetForegroundWindow()) { say(result = "no-window", last); return; }
    for (UINT i = 0; i < units; i++) {
        for (DWORD up = 0; up <= KEYEVENTF_KEYUP; up += KEYEVENTF_KEYUP) {
            INPUT *key = &keys[count++];
            key->type = INPUT_KEYBOARD;
            key->ki.wVk = 0;
            key->ki.wScan = request.text[i];
            key->ki.dwFlags = KEYEVENTF_UNICODE | up;
            key->ki.time = 0;
            key->ki.dwExtraInfo = 0;
        }
    }
    UINT sent = SendInput(count, keys, sizeof *keys);
    say(sent == count ? "sent" : sent ? "partial" : "blocked", last);
    result = sent == count ? "duplicate" : sent ? "partial" : "blocked";
}

/** 作品と子プロセスがすべて終わるのを待つ。 */
static DWORD WINAPI wait_for_exit(void *unused) {
    DWORD message;
    ULONG_PTR key;
    OVERLAPPED *process;
    while (GetQueuedCompletionStatus(port, &message, &key, &process, INFINITE)) {
        if (message == JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO) break;
    }
    ExitProcess(0);
}

static BOOL start(wchar_t *command) {
    STARTUPINFOW startup;
    PROCESS_INFORMATION process;
    JOBOBJECT_ASSOCIATE_COMPLETION_PORT association;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;
    SecureZeroMemory(&limits, sizeof limits);
    GetStartupInfoW(&startup);
    job = CreateJobObjectW(0, 0);
    port = CreateIoCompletionPort(INVALID_HANDLE_VALUE, 0, 0, 1);
    association.CompletionKey = 0;
    association.CompletionPort = port;
    SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, &association, sizeof association);
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
    SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits);
    if (!CreateProcessW(0, command, 0, 0, TRUE, CREATE_SUSPENDED, 0, 0, &startup, &process)) return FALSE;
    AssignProcessToJobObject(job, process.hProcess);
    ResumeThread(process.hThread);
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    CreateThread(0, 65536, wait_for_exit, 0, 0, 0);
    return TRUE;
}

void WINAPI entry(void) {
    static wchar_t path[MAX_PATH + 16];
    MSG message;
    text_path(path);
    // 先に登録する。デスクトップを受け持つ explorer が、作品の子として数えられないようにする
    BOOL ready = RegisterHotKey(0, HOTKEY, 0, VK_SCROLL);
    DWORD reason = ready ? 0 : GetLastError();
    if (!start(rest_of_command_line())) {
        say("start-failed", GetLastError());
        ExitProcess(1);
    }
    if (ready) say("ready", 1);
    else say("unavailable", reason);
    while (GetMessageW(&message, 0, 0, 0) > 0) if (message.message == WM_HOTKEY) send_text(path);
    ExitProcess(0);
}
