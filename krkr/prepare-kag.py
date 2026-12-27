"""吉里吉里2 の KAGParser を、吉里吉里Z 系の文字型とメッセージの形に合わせて書き出す。

使い方: prepare-kag.py <元の .cpp/.h があるフォルダ> <出力先>
ソースは GPL（デュアルライセンスのうち GPL を選択）。変更点は、このファイルに書かれた置換だけ。
"""
import re
import sys
from pathlib import Path

MESSAGES = {
    'TVPKAGNoLine': 'The scenario file %1 is empty',
    'TVPKAGCannotOmmitFirstLabelName': 'The first label name of a scenario cannot be omitted',
    'TVPKAGMalformedSaveData': 'Malformed save data',
    'TVPKAGLabelNotFound': 'Scenario file %1 has no label %2',
    'TVPLabelOrScriptInMacro': 'A label or iscript cannot be written in a macro',
    'TVPKAGInlineScriptNotEnd': '[endscript] or @endscript is not found',
    'TVPKAGSyntaxError': 'KAG tag syntax error',
    'TVPKAGCallStackUnderflow': 'return tag does not match any call tag',
    'TVPKAGReturnLostSync': 'The scenario file was changed: cannot find the return position',
    'TVPKAGSpecifyKAGParser': 'Specify an object of the KAGParser class',
    'TVPUnknownMacroName': 'Unknown macro name "%1"',
}

source, target = map(Path, sys.argv[1:])
target.mkdir(parents=True, exist_ok=True)
for name in ('KAGParser.h', 'KAGParser.cpp'):
    text = (source / name).read_bytes().decode('cp932').replace('\r\n', '\n')
    text = re.sub(r'\bwchar_t\b', 'tjs_char', text)
    text = re.sub(r'\b(std::)?wstring\b|\bstd::string\b', 'tjs_string', text)
    if name.endswith('.h'):
        end = text.rindex('#endif')
        text = text[:end] + 'extern tTJSNativeClass *TVPCreateNativeClass_KAGParser();\n' + text[end:]
    if name.endswith('.cpp'):
        used = [key for key in MESSAGES if re.search(rf'\b{key}\b', text)]
        block = ''.join(f'static const tjs_char *{key} = TJS_W("{MESSAGES[key]}");\n'.replace('\\', '').replace('"%1"")', "'%1'\")") for key in used)
        marker = '#include "EventIntf.h"\n'
        assert text.count(marker) == 1
        text = text.replace(marker, marker + block)
    (target / name).write_text(text, encoding='utf-8')
