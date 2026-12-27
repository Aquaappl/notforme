/* SPDX-License-Identifier: MIT */
// NOVEL 05 の画面との橋渡し。固定の合図だけを送り、作品の文字列は「text」として区別して渡す。
// 画面側は text を端末内用ログにだけ残し、公開用には載せない。
#include "tjsCommHead.h"
#include "CharacterSet.h"
#include "KAGParser.h"
#include "MsgIntf.h"
#include "ScriptMgnIntf.h"
#include "novel_web.h"
#include <emscripten.h>
#include <string>
#include <vector>

EM_JS(void, novel_event_js, (const char *kind, const char *text), {
	if (Module['onNovelEvent']) Module['onNovelEvent'](UTF8ToString(kind), UTF8ToString(text));
});

void NovelEvent(const char *kind, const ttstr &text)
{
	std::string utf8;
	TVPUtf16ToUtf8(utf8, text.AsStdString());
	novel_event_js(kind, utf8.c_str());
}

void NovelEventOnce(const char *kind, bool &sent)
{
	if (sent) return;
	sent = true;
	novel_event_js(kind, "");
}

EM_JS(void, novel_present_js, (), {
	if (Module['onNovelPresent']) Module['onNovelPresent']();
});

/** 画面へ描いた直後。同じ処理の中で呼ぶので、画面側は WebGL の内容を読み取れる。 */
void NovelPresented()
{
	novel_present_js();
}

// 本体に組み込んだ機能と同じ名前の DLL だけを、読み込めたことにする。
static bool IsBuiltin(tjs_string name)
{
	tjs_string::size_type slash = name.find_last_of(TJS_W("/\\>"));
	if (slash != tjs_string::npos) name = name.substr(slash + 1);
	for (auto &c : name) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
	return name == TJS_W("kagparser.dll") || name == TJS_W("wuvorbis.dll") || name == TJS_W("wuopus.dll") || name == TJS_W("menu.dll");
}

void NovelLoadPlugin(const ttstr &name)
{
	if (IsBuiltin(name.AsStdString())) return;
	NovelEvent("plugin-missing", name);
	// 無言で続けると、作品が後で分かりにくい失敗をする。Windows で DLL がないときと同じ例外にする。
	TVPThrowExceptionMessage(TJS_W("Cannot load Plugin %1"), name);
}

// 端末に日本語フォントがある前提にはできないため、配信物のフォントを 1 つだけ登録する。
void TVPAddSystemFontToFreeType(const std::string &storage, std::vector<tjs_string> *faces);
void TVPGetAllFontList(std::vector<tjs_string> &list)
{
	static std::vector<tjs_string> faces;
	if (faces.empty()) TVPAddSystemFontToFreeType("/fonts/default.ttf", &faces);
	list.insert(list.end(), faces.begin(), faces.end());
}

#include "compat.h"

EM_JS(int, novel_confirm_js, (const char *message), {
	return window.confirm(UTF8ToString(message)) ? 1 : 0;
});

/** 「はい・いいえ」を、ブラウザの確認の画面で尋ねる関数。 */
class tNovelConfirm : public tTJSDispatch
{
	tjs_error TJS_INTF_METHOD FuncCall(tjs_uint32 flag, const tjs_char *member, tjs_uint32 *hint, tTJSVariant *result, tjs_int count, tTJSVariant **param, iTJSDispatch2 *) override
	{
		if (member) return TJS_E_MEMBERNOTFOUND;
		if (count < 1) return TJS_E_BADPARAMCOUNT;
		std::string utf8;
		TVPUtf16ToUtf8(utf8, ttstr(*param[0]).AsStdString());
		const int answer = novel_confirm_js(utf8.c_str());
		if (result) *result = (tjs_int)answer;
		return TJS_S_OK;
	}
};

/**
 * スクリプトを読み込んだ直後に呼ぶ。標準の KAG3 の確認の画面は、返事があるまで処理を止める作りで、
 * ブラウザでは動かせない。KAG3 の確認用のクラスが定義されていたら、尋ねる関数だけを差し替える。
 */
void NovelAfterScript()
{
	static bool done = false;
	if (done) return;
	tTJSVariant found;
	TVPExecuteExpression(TJS_W("typeof global.YesNoDialogWindow != 'undefined'"), &found);
	if (!found.operator bool()) return;
	done = true;
	iTJSDispatch2 *confirm = new tNovelConfirm();
	tTJSVariant value(confirm, (iTJSDispatch2 *)nullptr);
	confirm->Release();
	iTJSDispatch2 *global = TVPGetScriptEngine()->GetGlobalNoAddRef();
	global->PropSet(TJS_MEMBERENSURE | TJS_IGNOREPROP, TJS_W("askYesNo"), nullptr, &value, global);
}

/** 起動スクリプトの直前に呼ぶ。 */
void NovelPrepareScripts()
{
	auto missing = [](const ttstr &condition) {
		tTJSVariant result;
		TVPExecuteExpression(condition, &result);
		return result.operator bool();
	};
	for (const auto &item : NovelCompat) if (missing(item.condition)) TVPExecuteScript(item.script);
	for (const tjs_char *name : NovelSilentClasses)
	{
		if (!missing(ttstr(TJS_W("typeof global.")) + name + TJS_W(" == 'undefined'"))) continue;
		ttstr script(NovelSilentScript);
		script.Replace(TJS_W("NAME"), name);
		TVPExecuteScript(script);
	}
}

tTJSNativeClass *TVPCreateNativeClass_KAGParser()
{
	return new tTJSNC_KAGParser();
}
