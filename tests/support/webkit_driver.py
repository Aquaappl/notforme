#!/usr/bin/env python3
"""WebKitGTK をテストから操作するための小さなドライバー。

WebDriver のセッションは一時的な保存領域しか持たず、OPFS が使えない（Safari の
プライベートブラウズと同じ）。圧縮 ZIP の経路まで本物の WebKit で確かめるため、
永続する保存領域を持つ WebView を直接作る。

標準入力から 1 行 1 件の JSON を受け取り、標準出力へ結果とイベントを返す。
"""
import json
import os
import sys
import threading

import gi

gi.require_version('Gtk', '4.0')
gi.require_version('WebKit', '6.0')
from gi.repository import GLib, Gtk, WebKit  # noqa: E402

# Safari では標準で有効だが、WebKitGTK では既定で無効の機能
FEATURES = {'FileSystem', 'AccessHandle', 'FileSystemWritableStream', 'StorageAPI', 'StorageAPIEstimate'}
FEATURES -= set(filter(None, os.environ.get('WEBKIT_DISABLE_FEATURES', '').split(',')))
WIDTH, HEIGHT = int(os.environ.get('VIEW_WIDTH', 900)), int(os.environ.get('VIEW_HEIGHT', 800))

output_lock = threading.Lock()


def emit(message):
    with output_lock:
        sys.stdout.write(json.dumps(message) + '\n')
        sys.stdout.flush()


class Driver:
    def __init__(self, profile):
        if profile:
            self.session = WebKit.NetworkSession.new(profile + '/data', profile + '/cache')
        else:
            self.session = WebKit.NetworkSession.new_ephemeral()
        self.settings = WebKit.Settings(enable_write_console_messages_to_stdout=True)
        features = WebKit.Settings.get_all_features()
        for i in range(features.get_length()):
            feature = features.get(i)
            if feature.get_identifier() in FEATURES:
                self.settings.set_feature_enabled(feature, True)
        self.views = {}
        self.pending_files = []
        self.answers = []

    def create(self, name):
        view = WebKit.WebView(network_session=self.session, settings=self.settings)
        view.connect('run-file-chooser', self.on_chooser)
        view.connect('script-dialog', self.on_dialog)
        view.connect('load-changed', lambda v, e: emit({'event': 'load', 'view': name, 'state': e.value_nick}))
        view.connect('web-process-terminated', lambda v, r: emit({'event': 'crash', 'view': name, 'reason': r.value_nick}))
        view.connect('resource-load-started', lambda v, r, q: emit({'event': 'request', 'view': name, 'url': q.get_uri(), 'method': q.get_http_method()}))
        window = Gtk.Window()
        window.set_default_size(WIDTH, HEIGHT)
        window.set_child(view)
        window.present()
        self.views[name] = (view, window)
        return view

    def on_chooser(self, _view, request):
        if self.pending_files:
            request.select_files(self.pending_files)
            self.pending_files = []
        else:
            request.cancel()
        return True

    def on_dialog(self, _view, dialog):
        kind = dialog.get_dialog_type().value_nick
        emit({'event': 'dialog', 'type': kind, 'message': dialog.get_message()})
        if kind in ('confirm', 'before-unload-confirm'):
            dialog.confirm_set_confirmed(self.answers.pop(0) if self.answers else True)
        return True

    def handle(self, command):
        number, name = command['id'], command.get('view', 'main')

        def reply(value=None):
            emit({'id': number, 'value': value})

        def fail(error):
            emit({'id': number, 'error': str(error)})

        try:
            op = command['op']
            if op == 'close':
                self.views.pop(name)[1].destroy()
                return reply()
            view = self.views[name][0] if name in self.views else self.create(name)
            if op == 'goto':
                view.load_uri(command['url'])
                reply()
            elif op == 'files':
                self.pending_files = command['paths']
                reply()
            elif op == 'init-script':
                view.get_user_content_manager().add_script(WebKit.UserScript.new(
                    command['source'], WebKit.UserContentInjectedFrames.ALL_FRAMES, WebKit.UserScriptInjectionTime.START, None, None))
                reply()
            elif op == 'answers':
                self.answers = command['answers']
                reply()
            elif op == 'eval':
                body = 'const r = await (%s)(...JSON.parse(input)); return JSON.stringify(r === undefined ? null : r)' % command['fn']
                values = GLib.Variant('a{sv}', {'input': GLib.Variant('s', json.dumps(command.get('args', [])))})

                def finished(source, result):
                    try:
                        reply(json.loads(source.call_async_javascript_function_finish(result).to_string()))
                    except Exception as error:  # GLib.Error をそのまま文字列で返す
                        fail(error)

                view.call_async_javascript_function(body, -1, values, None, None, None, finished)
            elif op == 'screenshot':
                def captured(source, result):
                    try:
                        source.get_snapshot_finish(result).save_to_png(command['path'])
                        reply()
                    except Exception as error:
                        fail(error)

                view.get_snapshot(WebKit.SnapshotRegion.VISIBLE, WebKit.SnapshotOptions.NONE, None, captured)
            else:
                fail('unknown op: ' + op)
        except Exception as error:
            fail(repr(error))
        return False


def main():
    Gtk.init()
    driver = Driver(sys.argv[1] if len(sys.argv) > 1 else None)
    loop = GLib.MainLoop()

    def read():
        for line in sys.stdin:
            GLib.idle_add(driver.handle, json.loads(line))
        GLib.idle_add(loop.quit)

    threading.Thread(target=read, daemon=True).start()
    emit({'event': 'ready', 'version': '%d.%d.%d' % (WebKit.get_major_version(), WebKit.get_minor_version(), WebKit.get_micro_version())})
    loop.run()


main()
