// EXE のヘッダーだけを読み、アーキテクチャを判定する。実行できるかどうかまでは判断しない。

const MACHINE_X86 = 0x14c
const MACHINE_X64 = 0x8664
const MACHINE_ARM64 = 0xaa64
const PE32 = 0x10b
const FLAG_DLL = 0x2000
const CLR_DIRECTORY = 14

async function view(blob, start, length) {
  return new DataView(await blob.slice(start, start + length).arrayBuffer())
}

const result = (arch, label, runnable = false, note = '') => ({ arch, label, runnable, note })

/** @returns {Promise<{arch: string, label: string, runnable: boolean, note: string}>} */
export async function inspectExe(blob) {
  const dos = await view(blob, 0, 64)
  if (dos.byteLength < 64 || dos.getUint16(0, true) !== 0x5a4d) return result('invalid', 'EXE ではない')
  const offset = dos.getUint32(60, true)
  // PE 署名 4 + COFF 20 + オプションヘッダー（PE32 は最大 224）
  const pe = await view(blob, offset, 248)
  if (pe.byteLength >= 2 && pe.getUint16(0, true) === 0x454e) return result('win16', '16ビット')
  if (pe.byteLength < 26 || pe.getUint32(0, true) !== 0x4550) return result('dos', 'DOS / 不明')
  const machine = pe.getUint16(4, true)
  if (machine === MACHINE_X64) return result('x64', '64ビット')
  if (machine === MACHINE_ARM64) return result('arm64', 'ARM64')
  if (machine !== MACHINE_X86 || pe.getUint16(24, true) !== PE32) return result('other', '対象外')
  if (pe.getUint16(22, true) & FLAG_DLL) return result('dll', 'DLL')
  const directory = 24 + 96 + CLR_DIRECTORY * 8
  const count = pe.byteLength >= 24 + 96 ? pe.getUint32(24 + 92, true) : 0
  const dotnet = count > CLR_DIRECTORY && pe.byteLength >= directory + 8 && pe.getUint32(directory, true) !== 0
  return dotnet
    ? result('x86', '32ビット .NET', true, '.NET 用の Wine Mono を含まないため、起動できない見込みです。')
    : result('x86', '32ビット', true)
}
