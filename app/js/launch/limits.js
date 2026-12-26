import { MiB } from '../core/format.js'

/** 範囲読み込みが使えない端末で、全体をメモリへ読み込んでよい上限。 */
export const MEMORY_FALLBACK_LIMIT = 256 * MiB
