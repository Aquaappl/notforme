export const KiB = 1024
export const MiB = 1024 * KiB
export const GiB = 1024 * MiB

export function humanSize(bytes) {
  if (bytes >= GiB) return (bytes / GiB).toFixed(2) + ' GiB'
  if (bytes >= MiB) return (bytes / MiB).toFixed(1) + ' MiB'
  return Math.ceil(bytes / KiB) + ' KiB'
}
