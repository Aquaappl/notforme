// 文字入力の補助プログラム（native/novel-input.c）の失敗を再現する、試験用の差し替え。
// 本体のソースはそのまま使い、2 つの関数の呼び先だけを、ビルド時の -D でここへ向ける。
//
// 入力を試みた回数で動作を決める。順番は tests/browser/input-failure.test.mjs と合わせている。
//   1 回目  送り先のウィンドウがない
//   3 回目  Windows が 1 文字も受け付けない
//   5 回目  最初の 1 文字だけを受け付ける
//   ほか    本来の動作
#include <windows.h>

static int attempt;

HWND WINAPI TestGetForegroundWindow(void) {
    return ++attempt == 1 ? 0 : GetForegroundWindow();
}

UINT WINAPI TestSendInput(UINT count, LPINPUT keys, int size) {
    if (attempt == 3) return 0;
    return SendInput(attempt == 5 ? 2 : count, keys, size);
}
