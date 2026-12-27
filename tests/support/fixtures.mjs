// テスト用データの生成。巨大なファイルはリポジトリに入れず、毎回ここで作る。
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { ROOT } from '../../scripts/deps.mjs'

export const KiB = 1024
export const MiB = 1024 * KiB
export const GiB = 1024 * MiB
const BLOCK = 256 * KiB

export const tempDir = name => mkdtempSync(join(process.env.NOVEL_TEST_TMP || tmpdir(), `novel04-${name}-`))
export const remove = path => rmSync(path, { recursive: true, force: true })

// ---- 内容 ----

/** 位置から内容が一意に決まる乱数列。どの範囲でも、生成し直して比較できる。 */
export function dense(seed) {
  const fill = (buffer, position) => {
    const words = new Uint32Array(buffer.buffer, buffer.byteOffset, buffer.length >> 2)
    for (let i = 0, index = position / 4; i < words.length; i++, index++) {
      let x = (Math.imul(index | 0, 0x9e3779b1) ^ Math.imul((index / 4294967296) | 0, 0x85ebca6b) ^ seed) >>> 0
      x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d)
      x = Math.imul(x ^ (x >>> 12), 0x297a2d39)
      words[i] = x ^ (x >>> 15)
    }
  }
  return {
    kind: '実データ',
    expect(offset, length) {
      const start = Math.floor(offset / 4) * 4
      const buffer = new Uint8Array(Math.ceil((offset + length - start) / 4) * 4)
      fill(buffer, start)
      return Buffer.from(buffer.subarray(offset - start, offset - start + length))
    },
    /** すべての内容を順に渡す */
    *chunks(size) {
      const buffer = new Uint8Array(MiB)
      for (let at = 0; at < size; at += MiB) {
        fill(buffer, at)
        yield { at, bytes: buffer.subarray(0, Math.min(MiB, size - at)) }
      }
    },
  }
}

/** 検査する位置にだけ印を書き、残りは穴（0）のままにした疎ファイル。 */
export function sparse(size) {
  const marks = new Map()
  for (const offset of probePoints(size)) {
    const at = Math.max(0, Math.min(size - 64, offset - 32))
    marks.set(at, Buffer.from(`<mark ${String(at).padStart(16, '0')} \xff\xfe\xef\xbb\xbf\x00\x80 `.padEnd(63, '#') + '>', 'latin1'))
  }
  const expect = (offset, length) => {
    const buffer = Buffer.alloc(length)
    for (const [at, mark] of marks) {
      const from = Math.max(at, offset)
      const to = Math.min(at + mark.length, offset + length)
      if (from < to) mark.copy(buffer, from - offset, from - at, to - at)
    }
    return buffer
  }
  return {
    kind: '疎ファイル',
    expect,
    *chunks(total) {
      const zero = Buffer.alloc(MiB)
      const touched = new Set([...marks.keys()].flatMap(at => [Math.floor(at / MiB), Math.floor((at + 63) / MiB)]))
      for (let at = 0; at < total; at += MiB) {
        const length = Math.min(MiB, total - at)
        const hole = !touched.has(at / MiB)
        yield { at, hole, bytes: hole ? zero.subarray(0, length) : expect(at, length) }
      }
    },
  }
}

/** 先頭、キャッシュの境界、1 GiB ごと（2 GiB・4 GiB・8 GiB を含む）、末尾。 */
export function probePoints(size) {
  const points = [0, BLOCK, 4 * BLOCK, 4 * GiB + BLOCK, 4 * GiB + 4 * BLOCK]
  for (let at = GiB; at < size; at += GiB) points.push(at)
  return [...new Set([...points.filter(at => at < size), size])]
}

/** probePoints の前後にまたがる、比較用の範囲。 */
export function probeRanges(size, width = 5000) {
  return probePoints(size).map(point => {
    const offset = Math.max(0, Math.min(size - width, point - Math.floor(width / 2)))
    return { offset, length: Math.min(width, size) }
  })
}

function writeContent(fd, base, content, size) {
  let crc = 0
  for (const { at, bytes, hole } of content.chunks(size)) {
    crc = crc32(bytes, crc)
    if (!hole) writeSync(fd, bytes, 0, bytes.length, base + at)
  }
  return crc
}

export function writeBigFile(path, content, size) {
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, 'w')
  ftruncateSync(fd, size)
  writeContent(fd, 0, content, size)
  closeSync(fd)
}

export function writeTree(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), content)
  }
  return dir
}

// ---- ZIP ----

const u16 = value => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b }
const u32 = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value >>> 0); return b }
const u64 = value => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b }
const MAX32 = 0xffffffff

/**
 * 壊れた ZIP や巨大な ZIP64 も作れる、最小の書き込み器。
 *
 * entries の各項目:
 *   name     文字列（UTF-8）または Buffer（生のバイト列）
 *   data     Buffer、または {content, size}（巨大な無圧縮データ）、または {deflate, size, crc}（圧縮済みの断片の列）
 *   method   0 = 無圧縮、8 = Deflate。ほかの値はそのまま書き込む
 *   flags    汎用フラグ（0x800 = UTF-8、1 = 暗号化）
 *   crc, size  指定すると、実際と違う値を書き込める
 */
export function writeZip(path, entries, { zip64 = false } = {}) {
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, 'w')
  let at = 0
  const put = bytes => { writeSync(fd, bytes, 0, bytes.length, at); at += bytes.length }
  const directory = []
  for (const entry of entries) {
    const name = Buffer.isBuffer(entry.name) ? entry.name : Buffer.from(entry.name)
    const { data = Buffer.alloc(0), method = 0, flags = 0 } = entry
    const offset = at
    const huge = !Buffer.isBuffer(data) && data.content
    const streamed = !Buffer.isBuffer(data) && data.deflate
    const body = huge || streamed ? null : method === 8 ? deflateRawSync(data) : data
    const size = entry.size ?? (body ? data.length : data.size)
    const header = (crc, compressed) => {
      const wide = zip64 || size >= MAX32 || compressed >= MAX32
      const extra = wide ? Buffer.concat([u16(1), u16(16), u64(size), u64(compressed)]) : Buffer.alloc(0)
      return Buffer.concat([
        u32(0x04034b50), u16(wide ? 45 : 20), u16(flags), u16(method), u16(0), u16(0x5a21), u32(crc),
        u32(wide ? MAX32 : compressed), u32(wide ? MAX32 : size), u16(name.length), u16(extra.length), name, extra,
      ])
    }
    let crc, compressed
    if (huge) {
      compressed = data.size
      at += header(0, compressed).length
      ftruncateSync(fd, at + data.size)
      crc = writeContent(fd, at, data.content, data.size)
      at += data.size
    } else if (streamed) {
      // 圧縮後の長さが決まる前なので、ヘッダーの長さだけ空けておく
      at += header(0, 0).length
      const start = at
      for (const chunk of data.deflate) put(chunk)
      compressed = at - start
      crc = data.crc
    } else {
      compressed = body.length
      crc = crc32(data)
      at += header(crc, compressed).length
      put(body)
    }
    crc = entry.crc ?? crc
    const local = header(crc, compressed)
    writeSync(fd, local, 0, local.length, offset)
    directory.push({ name, method, flags, crc, compressed, size, offset })
  }
  const start = at
  for (const { name, method, flags, crc, compressed, size, offset } of directory) {
    const wide = [size, compressed, offset].map(value => zip64 || value >= MAX32)
    const fields = [size, compressed, offset].filter((_, i) => wide[i]).map(u64)
    const extra = fields.length ? Buffer.concat([u16(1), u16(fields.length * 8), ...fields]) : Buffer.alloc(0)
    put(Buffer.concat([
      u32(0x02014b50), u16(45), u16(45), u16(flags), u16(method), u16(0), u16(0x5a21), u32(crc),
      u32(wide[1] ? MAX32 : compressed), u32(wide[0] ? MAX32 : size), u16(name.length), u16(extra.length),
      u16(0), u16(0), u16(0), u32(0), u32(wide[2] ? MAX32 : offset), name, extra,
    ]))
  }
  const length = at - start
  const large = zip64 || start >= MAX32 || directory.length >= 0xffff
  if (large) {
    const record = at
    put(Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(directory.length), u64(directory.length), u64(length), u64(start)]))
    put(Buffer.concat([u32(0x07064b50), u32(0), u64(record), u32(1)]))
  }
  const count = Math.min(directory.length, 0xffff)
  put(Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(count), u16(count), u32(large ? MAX32 : length), u32(large ? MAX32 : start), u16(0)]))
  closeSync(fd)
  return { size: at, directoryStart: start, entries: directory }
}

/**
 * 展開後が大きい Deflate データ。独立したブロックをつなぎ、全体を一度にメモリへ載せない。
 * 内容は「乱数 1 : 繰り返し 3」で、ほどよく縮む。
 */
export function bigDeflate(size, seed = 7) {
  const source = dense(seed)
  const expect = (offset, length) => {
    const buffer = Buffer.alloc(length)
    for (let i = 0; i < length;) {
      const position = offset + i
      const inner = position % 65536
      const base = position - inner
      const inPart = inner % 16384
      const count = Math.min(length - i, 16384 - inPart)
      source.expect(base + inPart, count).copy(buffer, i)
      i += count
    }
    return buffer
  }
  const state = { crc: 0 }
  function* deflate() {
    for (let at = 0; at < size; at += MiB) {
      const bytes = expect(at, Math.min(MiB, size - at))
      state.crc = crc32(bytes, state.crc)
      const last = at + MiB >= size
      // Z_SYNC_FLUSH で終えるとバイト境界にそろい、そのまま次のブロックをつなげられる
      yield deflateRawSync(bytes, { finishFlush: last ? 4 : 2, level: 1 })
    }
  }
  return { size, expect, deflate: deflate(), get crc() { return state.crc } }
}

// ---- EXE ----

const BUILD = join(ROOT, 'test-results/fixtures')
const compiler = () => process.env.MINGW_CC || 'i686-w64-mingw32-gcc'

/** ソースが変わったときだけ、mingw でビルドし直す。 */
function build(name, sources, command) {
  const output = join(BUILD, name)
  const newest = Math.max(...sources.map(source => statSync(join(ROOT, 'tests/fixtures', source)).mtimeMs))
  if (!existsSync(output) || statSync(output).mtimeMs < newest) {
    mkdirSync(BUILD, { recursive: true })
    command(output)
  }
  return readFileSync(output)
}
const run = (command, args) => execFileSync(command, args, { cwd: join(ROOT, 'tests/fixtures'), stdio: 'inherit' })

/** 検証用 EXE。 */
export const probeExe = () => build('probe.exe', ['probe.c'], output =>
  run(compiler(), ['-municode', '-mwindows', '-O1', '-s', '-Wno-unused', '-o', output, 'probe.c', '-lshell32', '-lgdi32']))

/** 入力の失敗を起こせるようにした、文字入力の補助プログラム。本体のソースは配信するものと同じ。 */
export const faultyInputHelper = () => build('novel-input-faults.exe', ['../../native/novel-input.c', 'input-faults.c'], output => {
  const flags = ['-Os', '-ffreestanding', '-fno-asynchronous-unwind-tables', '-c']
  const objects = ['novel-input.o', 'input-faults.o'].map(name => join(BUILD, name))
  run(compiler(), [...flags, '-D_USER32_', '-DSendInput=TestSendInput', '-DGetForegroundWindow=TestGetForegroundWindow', '-o', objects[0], '../../native/novel-input.c'])
  run(compiler(), [...flags, '-o', objects[1], 'input-faults.c'])
  run(compiler(), ['-s', '-nostdlib', '-mconsole', '-Wl,-e,_entry@0', '-o', output, ...objects, '-lkernel32', '-luser32'])
})

// どこにも存在しない DLL の関数を呼ぶ、EXE とプラグイン DLL
const importLibrary = () => {
  const library = join(BUILD, 'libnovel04missing.a')
  run(compiler().replace(/gcc[\w-]*$/, 'dlltool'), ['-k', '-d', 'missing.def', '-l', library])
  return library
}
const needsMissing = flags => output => run(compiler(), [...flags, '-O1', '-s', '-o', output, 'needs-missing.c', importLibrary()])
export const missingDllExe = () => build('needs-missing.exe', ['needs-missing.c', 'missing.def'], needsMissing(['-mwindows']))
export const brokenPlugin = () => build('plugin.dll', ['needs-missing.c', 'missing.def'], needsMissing(['-shared', '-DPLUGIN']))

/** 判定だけに使う、ヘッダーしかない EXE。 */
export function fakeExe({ machine = 0x14c, magic = 0x10b, characteristics = 0x102, clr = false, padding = 0 } = {}) {
  const exe = Buffer.alloc(0x400 + padding)
  exe.writeUInt16LE(0x5a4d, 0)
  exe.writeUInt32LE(0x80, 60)
  exe.writeUInt32LE(0x4550, 0x80)
  exe.writeUInt16LE(machine, 0x84)
  exe.writeUInt16LE(characteristics, 0x80 + 22)
  exe.writeUInt16LE(magic, 0x80 + 24)
  const directories = magic === 0x20b ? 24 + 112 : 24 + 96
  exe.writeUInt32LE(16, 0x80 + directories - 4)
  if (clr) exe.writeUInt32LE(0x2000, 0x80 + directories + 14 * 8)
  return exe
}
export const fakeX64 = () => fakeExe({ machine: 0x8664, magic: 0x20b })
