// 吉里吉里２にあって吉里吉里Z 系にない機能のうち、標準の KAG3 などの一般的なスクリプトが前提にするもの。
// 作品名やファイル名では分岐しない。すでに定義されているものには手を出さない。
//
// 表示や再生のできないもの（メニュー、MIDI、CD）は、呼び出しても止まらない入れ物だけを用意する。

struct tNovelCompat { const tjs_char *condition; const tjs_char *script; };
static const tNovelCompat NovelCompat[] = {

{ TJS_W("typeof global.MenuItem == 'undefined'"), uR"TJS(
class MenuItem {
	var window, parent, children = [], caption = "", checked = false, enabled = true, visible = true;
	var group = 0, radio = false, shortcut = "", bitmap, HMENU = 0;
	function MenuItem(window, caption = "") { this.window = window; this.caption = caption; }
	function finalize() {
		var list = children;
		children = [];
		for (var i = 0; i < list.count; i++) if (isvalid list[i]) invalidate list[i];
	}
	function add(item) { insert(item, children.count); }
	function insert(item, index) { children.insert(index, item); item.parent = this; }
	function remove(item) { children.remove(item); item.parent = null; }
	function popup(flags, x, y) { return 0; }
	function fireClick() { if (enabled) onClick(); }
	function onClick() { if (window !== null && isvalid window && typeof window.action != "undefined") window.action(%[type: "onClick", target: this]); }
	property root { getter { var item = this; while (item.parent !== void && item.parent !== null) item = item.parent; return item; } }
	property index {
		getter { return parent ? parent.children.find(this) : 0; }
		setter(value) { if (parent) { parent.children.remove(this); parent.children.insert(value, this); } }
	}
}
property __novelWindowMenu {
	getter {
		if (typeof this.__novelMenu == "undefined") this.__novelMenu = new global.MenuItem(this, "");
		return this.__novelMenu;
	}
}
&Window.menu = &__novelWindowMenu incontextof null;
)TJS" },

{ TJS_W("typeof Window.innerSunken == 'undefined'"), uR"TJS(
Window.innerSunken = false;
Window.showScrollBars = false;
Window.layerLeft = 0;
Window.layerTop = 0;
Window.setLayerPos = function(left, top) { layerLeft = left; layerTop = top; } incontextof null;
Window.beginMove = function() {} incontextof null;
Window.registerMessageReceiver = function(mode, proc, userdata) {} incontextof null;
Window.HWND = 0;
)TJS" },

{ TJS_W("typeof global.Pad == 'undefined'"), uR"TJS(
class Pad {
	var borderStyle = 0, caption = "", title = "", color = 0, fileName = "", fontBold = false, fontColor = 0, fontFace = "", fontHeight = 12, fontItalic = false;
	var fontSize = 9, fontStrikeOut = false, fontUnderline = false, left = 0, top = 0, width = 320, height = 240, opacity = 255, readOnly = false;
	var showScrollBars = 0, showStatusBar = false, statusText = "", text = "", visible = false, wordWrap = false;
	function Pad() {}
	function onClose() {}
}
)TJS" },

{ TJS_W("typeof Debug.console == 'undefined'"), uR"TJS(
Debug.console = %[visible: false];
)TJS" },
{ TJS_W("typeof Debug.controller == 'undefined'"), uR"TJS(
Debug.controller = %[visible: false];
)TJS" },
{ TJS_W("typeof System.inputString == 'undefined'"), uR"TJS(
System.inputString = function(title, prompt, initial) { return void; } incontextof null;
)TJS" },
{ TJS_W("typeof Storages.searchCD == 'undefined'"), uR"TJS(
Storages.searchCD = function(label) { return ""; } incontextof null;
)TJS" },

// 重ね合わせの古い名前。今の名前の、同じ意味の機能へ渡す。
{ TJS_W("typeof Layer.pileRect == 'undefined'"), uR"TJS(
Layer.pileRect = function(dl, dt, src, sl, st, sw, sh, opa = 255) { operateRect(dl, dt, src, sl, st, sw, sh, omAlpha, opa); } incontextof null;
Layer.blendRect = function(dl, dt, src, sl, st, sw, sh, opa = 255) { operateRect(dl, dt, src, sl, st, sw, sh, omOpaque, opa); } incontextof null;
Layer.stretchPile = function(dl, dt, dw, dh, src, sl, st, sw, sh, opa = 255, type = 0) { operateStretch(dl, dt, dw, dh, src, sl, st, sw, sh, omAlpha, opa, type); } incontextof null;
Layer.stretchBlend = function(dl, dt, dw, dh, src, sl, st, sw, sh, opa = 255, type = 0) { operateStretch(dl, dt, dw, dh, src, sl, st, sw, sh, omOpaque, opa, type); } incontextof null;
Layer.affinePile = function(src, sl, st, sw, sh, affine, a, b, c, d, e, f, opa = 255, type = 0) { operateAffine(src, sl, st, sw, sh, affine, a, b, c, d, e, f, omAlpha, opa, type); } incontextof null;
Layer.affineBlend = function(src, sl, st, sw, sh, affine, a, b, c, d, e, f, opa = 255, type = 0) { operateAffine(src, sl, st, sw, sh, affine, a, b, c, d, e, f, omOpaque, opa, type); } incontextof null;
)TJS" },

};

// 再生できない音源。KAG3 は「クラス.状態」の形でも参照するため、変数ではなくプロパティにする。NAME は名前に置き換える。
static const tjs_char *const NovelSilentClasses[] = { TJS_W("MIDISoundBuffer"), TJS_W("CDDASoundBuffer") };
static const tjs_char NovelSilentScript[] = uR"TJS(
class NAME {
	var owner, __status = "unload", __volume = 100000, __volume2 = 100000, __looping = false, __position = 0, __paused = false;
	function NAME(owner) { this.owner = owner; }
	function finalize() {}
	property status { getter { return this.__status; } }
	property volume { getter { return this.__volume; } setter(value) { this.__volume = value; } }
	property volume2 { getter { return this.__volume2; } setter(value) { this.__volume2 = value; } }
	property looping { getter { return this.__looping; } setter(value) { this.__looping = value; } }
	property position { getter { return this.__position; } setter(value) { this.__position = value; } }
	property paused { getter { return this.__paused; } setter(value) { this.__paused = value; } }
	function open(name) { Debug.message("この形式の音は再生できません: " + name); this.__status = "stop"; this.onStatusChanged("stop"); }
	function play() { if (this.__status != "play") { this.__status = "play"; this.onStatusChanged("play"); } }
	function stop() { if (this.__status == "play") { this.__status = "stop"; this.onStatusChanged("stop"); } }
	function fade(to, time, delay = 0) { this.__volume = to; this.onFadeCompleted(); }
	function stopFade() {}
	function onStatusChanged(value) { if (owner !== null && isvalid owner && typeof owner.action != "undefined") owner.action(%[type: "onStatusChanged", target: this, status: value]); }
	function onFadeCompleted() { if (owner !== null && isvalid owner && typeof owner.action != "undefined") owner.action(%[type: "onFadeCompleted", target: this]); }
}
NAME.midiOut = function(message) {} incontextof null;
)TJS";
