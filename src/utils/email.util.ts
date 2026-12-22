/**
 * Escape HTML untuk teks & atribut. `$` juga di-encode karena
 * EmailTemplateRepository.render memakai String.replaceAll, yang
 * menginterpretasikan pola `$&`, `$'`, dll. pada string pengganti.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\$/g, '&#36;');
}

/** Contoh: "25 Desember 2026 pukul 14.30" (zona Asia/Jakarta). */
export function formatJakartaDateTime(date: Date): string {
  const datePart = date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
  const timePart = date.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Jakarta',
  });
  return `${datePart} pukul ${timePart}`;
}
