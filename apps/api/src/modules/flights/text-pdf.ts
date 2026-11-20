/** PDF string literal: printable ASCII only, with the PDF escape characters escaped. */
function pdfText(line: string): string {
  const ascii: string = line.replace(/[^\x20-\x7E]/g, '?');
  return `(${ascii.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')})`;
}

/**
 * FLT-23: a single-page A4 PDF with one line of Helvetica text per entry. No dependency is needed for this simple ticket.
 * Characters outside printable ASCII are shown as "?" because the standard font has no wider encoding here.
 */
export function textPdf(lines: readonly string[]): Buffer {
  const content: string = ['BT', '/F1 12 Tf', '16 TL', '56 790 Td', ...lines.map((line: string): string => `${pdfText(line)} Tj T*`), 'ET'].join('\n');
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];
  const header: string = '%PDF-1.4\n';
  const offsets: number[] = [];
  const body: string = objects.reduce((text: string, object: string, index: number): string => {
    offsets.push(Buffer.byteLength(header + text, 'latin1'));
    return `${text}${index + 1} 0 obj\n${object}\nendobj\n`;
  }, '');
  const xrefOffset: number = Buffer.byteLength(header + body, 'latin1');
  const xref: string = ['xref', `0 ${objects.length + 1}`, '0000000000 65535 f ', ...offsets.map((offset: number): string => `${String(offset).padStart(10, '0')} 00000 n `)].join('\n');
  return Buffer.from(`${header}${body}${xref}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`, 'latin1');
}
