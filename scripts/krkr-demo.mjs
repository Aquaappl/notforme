// 吉里吉里モードの動作テストに使う、自作のデータを組み立てる。素材はすべてこのリポジトリで作ったもの。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { ROOT } from './deps.mjs'

function png(width, height, color) {
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0, at = 0; y < height; y++) {
    rows[at++] = 0
    for (let x = 0; x < width; x++, at += 3) rows.set(color(x / width, y / height), at)
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const size = Buffer.alloc(4), sum = Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

const mix = (a, b, t) => a.map((value, i) => Math.round(value + (b[i] - value) * t))
const hills = (sky, glow, ground) => png(800, 600, (x, y) => {
  const ridge = 0.62 + 0.08 * Math.sin(x * 7) + 0.03 * Math.sin(x * 19)
  return y > ridge ? mix(ground, [10, 16, 26], (y - ridge) * 2) : mix(sky, glow, y / 0.7)
})

function wav(seconds, rate, wave) {
  const data = Buffer.alloc(seconds * rate * 2)
  for (let i = 0; i < seconds * rate; i++) data.writeInt16LE(Math.round(wave(i / rate) * 32767), i * 2)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

const source = name => readFileSync(join(ROOT, 'krkr/demo', name))
export const demoFiles = () => ({
  'startup.tjs': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(source('startup.tjs').toString(), 'utf16le')]),
  'first.ks': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(source('first.ks').toString(), 'utf16le')]),
  'background.png': hills([38, 70, 130], [250, 190, 140], [40, 80, 70]),
  'background2.png': hills([20, 24, 60], [90, 70, 130], [30, 40, 60]),
  'tone.ogg': source('tone.ogg'),
  'tone.wav': wav(1, 22050, t => 0.25 * Math.sin(2 * Math.PI * 523 * t) * Math.max(0, 1 - t)),
})
