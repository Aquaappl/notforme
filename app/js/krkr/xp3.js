// 標準の XP3 アーカイブを読み取り、吉里吉里モードで動かせそうかを端末内で診断する。
//
// 拡張子では判断しない。署名と目次を読み、起動スクリプトを実際に取り出して、目次にあるチェックサムと比べる。
// 一致しなければ独自の保護が掛かっていると見なし、解除は試みない。
import { NovelError } from '../core/errors.js'

const SIGNATURE = [0x58, 0x50, 0x33, 0x0d, 0x0a, 0x20, 0x0a, 0x1a, 0x8b, 0x67, 0x01]
const CONTINUE = 0x80
const MAX_INDEX = 64 * 1048576
const MAX_ENTRIES = 200000
const MAX_SCRIPT = 4 * 1048576
const MAX_SCAN = 16 * 1048576

/** エンジンに組み込んである機能の、DLL としての名前。krkr/src/novel_web.cpp と合わせる。 */
export const BUILTIN_PLUGINS = new Set(['kagparser.dll', 'wuvorbis.dll', 'wuopus.dll', 'menu.dll'])

const broken = message => new NovelError('inspect', 'xp3-broken', message)
const read = async (blob, start, length) => {
  if (!(start >= 0 && length >= 0 && start + length <= blob.size)) throw broken('XP3 の目次が、ファイルの範囲を超えています。')
  return new DataView(await blob.slice(start, start + length).arrayBuffer())
}
const integer = (view, offset) => {
  const value = view.getBigUint64(offset, true)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw broken('XP3 の目次の値が大きすぎます。')
  return Number(value)
}

/** 展開後の大きさを確かめながら zlib を展開する。申告より大きければ途中でやめる。 */
async function inflate(blob, size) {
  const out = new Uint8Array(size)
  let used = 0
  const reader = blob.stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (used + value.length > size) throw broken('展開後の大きさが、目次と違います。')
      out.set(value, used)
      used += value.length
    }
  } catch (error) {
    reader.cancel().catch(() => {})
    throw error instanceof NovelError ? error : broken('XP3 の圧縮データを展開できません。')
  }
  if (used !== size) throw broken('展開後の大きさが、目次と違います。')
  return out
}

function* chunks(view, start, end) {
  while (start < end) {
    if (start + 12 > end) throw broken('XP3 の目次が途中で切れています。')
    const name = String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + start, 4))
    const size = integer(view, start + 4)
    start += 12
    if (start + size > end) throw broken('XP3 の目次が途中で切れています。')
    yield { name, start, end: start + size }
    start += size
  }
}

function parseFile(view, start, end) {
  const file = { path: '', size: 0, segments: [], adler: null }
  for (const chunk of chunks(view, start, end)) {
    if (chunk.name === 'info') {
      const length = view.getUint16(chunk.start + 20, true)
      if (chunk.start + 22 + length * 2 > chunk.end) throw broken('XP3 のファイル名が途中で切れています。')
      file.size = integer(view, chunk.start + 4)
      for (let i = 0; i < length; i++) file.path += String.fromCharCode(view.getUint16(chunk.start + 22 + i * 2, true))
    } else if (chunk.name === 'segm') {
      for (let at = chunk.start; at + 28 <= chunk.end; at += 28) {
        file.segments.push({ packed: (view.getUint32(at, true) & 7) === 1, start: integer(view, at + 4), size: integer(view, at + 12), stored: integer(view, at + 20) })
      }
    } else if (chunk.name === 'adlr') {
      file.adler = view.getUint32(chunk.start, true)
    }
  }
  return file
}

/** @returns {Promise<null | {path: string, size: number, segments: object[], adler: number | null}[]>} XP3 でなければ null */
export async function readIndex(blob) {
  if (blob.size < 19) return null
  const head = await read(blob, 0, 19)
  if (SIGNATURE.some((byte, i) => head.getUint8(i) !== byte)) return null
  const files = []
  let pointer = 11
  for (let round = 0; ; round++) {
    if (round > 8) throw broken('XP3 の目次がつながり続けています。')
    const at = integer(await read(blob, pointer, 8), 0)
    const flag = (await read(blob, at, 1)).getUint8(0)
    const packed = (flag & 7) === 1
    const sizes = await read(blob, at + 1, packed ? 16 : 8)
    const stored = integer(sizes, 0)
    const size = packed ? integer(sizes, 8) : stored
    if (size > MAX_INDEX || stored > MAX_INDEX) throw broken('XP3 の目次が大きすぎます。')
    const from = at + 1 + sizes.byteLength
    const raw = await read(blob, from, stored)
    const view = packed ? new DataView((await inflate(new Blob([raw]), size)).buffer) : raw
    for (const chunk of chunks(view, 0, view.byteLength)) if (chunk.name === 'File') files.push(parseFile(view, chunk.start, chunk.end))
    if (files.length > MAX_ENTRIES) throw broken('XP3 の中のファイルが多すぎます。')
    if (!(flag & CONTINUE)) return files
    pointer = from + stored
  }
}

export async function extract(blob, file, limit = MAX_SCRIPT) {
  if (file.size > limit) throw broken('スクリプトが大きすぎます。')
  const out = new Uint8Array(file.size)
  let used = 0
  for (const { packed, start, size, stored } of file.segments) {
    // 圧縮していなければ、格納した大きさと元の大きさは同じ。違うまま読むと、上限を超える量をメモリに載せてしまう
    if (used + size > out.length || start + stored > blob.size || (!packed && stored !== size)) {
      throw new NovelError('inspect', 'xp3-range', 'XP3 の中のファイルの範囲が正しくありません。')
    }
    const part = blob.slice(start, start + stored)
    out.set(packed ? await inflate(part, size) : new Uint8Array(await part.arrayBuffer()), used)
    used += size
  }
  return out
}

export function adler32(bytes) {
  let a = 1, b = 0
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(bytes.length, i + 3800)
    for (; i < end; i++) b += a += bytes[i]
    a %= 65521
    b %= 65521
  }
  return ((b << 16) | a) >>> 0
}

/** スクリプトの中の Plugins.link("….dll")。ASCII だけを見るので、文字コードには依存しない。 */
export function linkedPlugins(bytes) {
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe
  let text = ''
  for (let i = wide ? 2 : 0; i < bytes.length; i += wide ? 2 : 1) text += String.fromCharCode(bytes[i])
  return [...text.matchAll(/Plugins\s*\.\s*link\s*\(\s*["']([\w .\-/]+?\.(?:dll|tpm))["']/gi)].map(match => match[1].split('/').pop().toLowerCase())
}

const depth = path => path.split('/').length
const base = path => path.split('/').pop().toLowerCase()
const isStartup = path => path.replaceAll('\\', '/').toLowerCase() === 'startup.tjs'

const SAMPLES = 8
const MAX_SAMPLE = 1048576

/**
 * 起動スクリプトだけを標準の形で置き、残りに独自の保護をかけた作品がある。
 * 小さめのファイルを全体から少しずつ取り出し、半分を超えてチェックサムと合わなければ、保護されていると見なす。
 */
async function isProtected(blob, index) {
  const small = index.filter(file => file.size > 0 && file.size <= MAX_SAMPLE && !isStartup(file.path))
  const step = Math.max(1, Math.floor(small.length / SAMPLES))
  let checked = 0
  let wrong = 0
  for (let i = 0; i < small.length && checked < SAMPLES; i += step) {
    checked++
    try {
      if (adler32(await extract(blob, small[i])) !== small[i].adler) wrong++
    } catch {
      wrong++
    }
  }
  return wrong * 2 > checked
}

/**
 * @param {{path: string, blob: Blob}[]} files
 * @returns {Promise<null | {project: string, archives: number, verdict: string, plugins: string[], unread: number, video: boolean}>}
 *   吉里吉里の作品らしいものが何もなければ null。
 *   verdict: ready / needs-plugins / protected / no-startup / broken
 */
export async function diagnose(files) {
  const named = files.filter(({ path }) => /\.xp3$/i.test(path)).sort((a, b) => depth(a.path) - depth(b.path) || (base(b.path) === 'data.xp3') - (base(a.path) === 'data.xp3'))
  const loose = files.filter(({ path }) => base(path) === 'startup.tjs').sort((a, b) => depth(a.path) - depth(b.path))[0]
  if (!named.length && !loose) return null
  const result = { project: '', archives: 0, verdict: 'no-startup', plugins: [], unread: 0, video: false }
  const scripts = [] // { read(), path }
  let damaged = 0
  let startup = null
  let locked = false
  for (const { path, blob } of named) {
    let index
    try {
      index = await readIndex(blob)
    } catch {
      damaged++
      continue
    }
    if (!index) {
      damaged++
      continue
    }
    result.archives++
    locked ||= await isProtected(blob, index)
    result.video ||= index.some(file => /\.(wmv|mpe?g|avi|mp4)$/i.test(file.path))
    const entry = index.find(file => isStartup(file.path))
    if (entry && !startup) {
      startup = { blob, entry }
      result.project = path
    }
    for (const file of index) if (/\.tjs$/i.test(file.path)) scripts.push({ size: file.size, load: () => extract(blob, file) })
  }
  result.video ||= files.some(({ path }) => /\.(wmv|mpe?g|avi)$/i.test(path))
  if (startup) {
    try {
      const { blob, entry } = startup
      const content = await extract(blob, entry)
      // チェックサムがないものは、エンジンも標準の XP3 として受け付けない
      result.verdict = adler32(content) === entry.adler ? 'ready' : 'protected'
    } catch (error) {
      result.verdict = error.code === 'xp3-range' ? 'broken' : 'protected'
    }
  } else if (loose) {
    result.project = loose.path.slice(0, -'startup.tjs'.length)
    result.verdict = 'ready'
  } else if (damaged) {
    result.verdict = result.archives ? 'no-startup' : 'broken'
  }
  if (result.verdict === 'ready' && locked) result.verdict = 'protected'
  if (result.verdict !== 'ready') return result

  if (!startup) for (const { path, blob } of files) if (/\.tjs$/i.test(path)) scripts.push({ size: blob.size, load: async () => new Uint8Array(await blob.slice(0, MAX_SCRIPT).arrayBuffer()) })
  const found = new Set()
  let scanned = 0
  for (const { size, load } of scripts) {
    if (scanned + size > MAX_SCAN) {
      result.unread++
      continue
    }
    scanned += size
    try {
      const bytes = await load()
      // コンパイル済み、または吉里吉里の簡易暗号化。中の指定は読み取れない
      if ((bytes[0] === 0x54 && bytes[4] === 0x31) || (bytes[0] === 0xfe && bytes[1] === 0xfe)) result.unread++
      for (const name of linkedPlugins(bytes)) if (!BUILTIN_PLUGINS.has(name)) found.add(name)
    } catch {
      result.unread++
    }
  }
  result.plugins = [...found].sort()
  if (found.size) result.verdict = 'needs-plugins'
  return result
}
