// Boxedwine 26R2 に同梱された shell / HTML / CSS への変更点。
//
// 置換元は一字一句の一致を要求し、ちょうど 1 か所に当たらなければビルドを失敗させる。
// エンジン本体の boxedwine.wasm は変更しない。boxedwine.js は、画面の転送だけを速くする。

export function applyPatches(name, text, patches) {
  for (const { find, replace } of patches) {
    const count = text.split(find).length - 1
    if (count !== 1) throw new Error(`${name}: 置換元が ${count} か所あります（1 か所のはず）:\n${find}`)
    text = text.replace(find, () => replace)
  }
  return text
}

const after = (find, addition) => ({ find, replace: find + addition })

export const SHELL_PATCHES = [
  // NOVEL 04 の画面から開かれたときだけ有効になる。単独で開くと元の動作のまま。
  after(`        let ALLOW_PARAM_OVERRIDE_FROM_URL = true;\n`, `
        // NOVEL 04: 親ページとの連携
        const novelHost = parent !== window ? parent.novelHost : null;
        const novelRuntime = novelHost ? import('../../js/launch/runtime-mount.js') : null;
        novelRuntime?.catch(error => novelHost.fail('runtime', error));
`),

  // NOVEL はサーバーに作品別 JIT キャッシュを置かない。空のDBの初期化と404待ちを省く。
  {
    find: "    var req = indexedDB.open('boxedwine-wasm-jit', 1);",
    replace: `    if (novelHost && !Config.recordJITCache) return queueMicrotask(done);
    var req = indexedDB.open('boxedwine-wasm-jit', 1);`,
  },

  // 起動する EXE・引数・作業フォルダは URL に載せず、親ページから直接受け取る。
  {
    find: 'Config.Program = getExecutable();',
    replace: 'Config.Program = novelHost ? novelHost.launch.command[0] : getExecutable();',
  },
  {
    find: 'Config.ProgramArgs = getProgramArgs();',
    replace: 'Config.ProgramArgs = novelHost ? novelHost.launch.command.slice(1) : getProgramArgs();',
  },
  {
    find: 'Config.WorkingDir = getWorkingDir();',
    replace: `Config.WorkingDir = novelHost ? '/home/username/.wine/dosdevices/d:/' + novelHost.launch.workDir : getWorkingDir();`,
  },

  // ゲームのファイルは仮想ドライブとして用意する。
  after('        function buildAppFileSystem(callback) {\n', `            if (novelHost) {
                return novelRuntime.then(runtime => runtime.mountFiles(FS, Config)).then(callback).catch(failArchiveSetup);
            }
`),

  // 文字入力の補助プログラムを、作品のフォルダ（D:）とは別の場所に置く。
  after('	            params.push("d");\n', `
            if (novelHost?.launch.inputHelper) params.push("-mount", "/novel-input", "/opt/novel04");
`),

  // Wine の実行環境は、可能なら端末内のファイルから範囲読み込みする。
  {
    find: `                                loadFile(Config.locateRootBaseUrl, Config.rootZipFile, (rootZipfileBytes) => {
                                    createFile("/", Config.rootZipFile, rootZipfileBytes);
                                    buildBrowserFileSystem();
                                });
`,
    replace: `                                const loadRootIntoMemory = () => new Promise(resolve => {
                                    loadFile(Config.locateRootBaseUrl, Config.rootZipFile, (rootZipfileBytes) => {
                                        createFile("/", Config.rootZipFile, rootZipfileBytes);
                                        resolve();
                                    });
                                });
                                (novelHost
                                    ? novelRuntime.then(runtime => runtime.mountWineImage(FS, Config, loadRootIntoMemory))
                                    : loadRootIntoMemory()
                                ).then(buildBrowserFileSystem).catch(failArchiveSetup);
`,
  },
  after('            Config.archiveSetupFailed = true;\n', `            novelHost?.fail('mount', error);
`),

  // ログは親ページで件数を制限して持つ。元の実装は textarea へ際限なく追記するため、上限を設ける。
  {
    find: `            console.log(text);
            if (element) {
              element.value += text + "\\n";`,
    replace: `            console.log(text);
            novelHost?.log(text, false);
            if (element) {
              element.value = (element.value + text + "\\n").slice(-32768);`,
  },
  {
    find: `			console.error(text);
            var element = document.getElementById('output');
            if (element) {
              element.value += text + "\\n";`,
    replace: `			console.error(text);
            novelHost?.log(text, true);
            var element = document.getElementById('output');
            if (element) {
              element.value = (element.value + text + "\\n").slice(-32768);`,
  },
]

export const ENGINE_PATCHES = [
  // 1 画素を 4 回に分けて書いていたものを、1 回で書く。JIT なしでは、これだけで実行時間の数 % を占めていた。
  {
    find: 'for(var i=0,j=0;i<count;++i,j+=4){var pixel=softwareHeap[source+i];rgba[j]=pixel>>16&255;rgba[j+1]=pixel>>8&255;rgba[j+2]=pixel&255;rgba[j+3]=255}',
    replace: 'var words=new Uint32Array(rgba.buffer);for(var i=0;i<count;++i){var pixel=softwareHeap[source+i];words[i]=pixel>>>16&255|pixel&65280|(pixel&255)<<16|4278190080}',
  },
]

// 実行画面からも外部へ通信できないようにする。'unsafe-inline' は元の HTML の onclick に、
// 'unsafe-eval' と blob: は JIT が作る WebAssembly モジュールの読み込みに必要。
const RUNTIME_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; "
  + "style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data:; img-src 'self' blob: data:; media-src 'self' blob: data:; "
  + "worker-src 'self' blob:; form-action 'none'; base-uri 'none'"

export const HTML_PATCHES = [
  after('<!doctypehtml><html lang=en-us><head><meta content="text/html; charset=utf-8"http-equiv=Content-Type>',
    `<meta http-equiv="Content-Security-Policy" content="${RUNTIME_CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,">`),
  after('<link href=boxedwine.css rel=stylesheet>', '<link href=../novel.css rel=stylesheet>'),
  { find: 'type=checkbox checked onclick=toggleConsole()', replace: 'type=checkbox onclick=toggleConsole()' },
]
