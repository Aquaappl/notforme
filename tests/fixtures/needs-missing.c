// 存在しない novel04missing.dll に依存する EXE と DLL。読み込みに失敗することだけを確かめる。
#include <windows.h>

__declspec(dllimport) int WINAPI novel04_missing(void);

#ifdef PLUGIN
__declspec(dllexport) int WINAPI plugin(void) { return novel04_missing(); }
#else
int WINAPI WinMain(HINSTANCE instance, HINSTANCE previous, LPSTR command, int show) { return novel04_missing(); }
#endif
