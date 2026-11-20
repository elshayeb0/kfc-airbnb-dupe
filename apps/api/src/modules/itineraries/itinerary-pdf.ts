import type { SummaryCategory } from './budget-summary';

/** ITN-28: printable characters per line at 10 pt Helvetica inside the A4 margins, and lines per page. */
export const pdfLineWidth: number = 92;
export const pdfLinesPerPage: number = 52;

/** ITN-28: one activity as printed: optional local time and cost, then the wrapped description. */
export interface PdfActivity {
  readonly time: string | null;
  readonly name: string;
  readonly description: string;
  readonly cost: string | null;
}

/** ITN-28: one printed day with its own entries; amounts are the original amounts with their currency, for example "10 EUR". */
export interface PdfDay {
  readonly number: number;
  readonly date: string;
  readonly cityName: string;
  readonly notes: string | null;
  readonly activities: readonly PdfActivity[];
  readonly budgets: readonly string[];
  readonly transports: readonly string[];
  readonly bookings: readonly string[];
}

/** ITN-28: the converted budget summary as printed. */
export interface PdfSummary {
  readonly currency: string;
  readonly rateDate: string;
  readonly usingCachedRates: boolean;
  readonly categories: readonly { readonly category: SummaryCategory; readonly amount: string }[];
  readonly total: string;
}

/** ITN-28: everything the export prints, read by the owning operation from one coherent snapshot. */
export interface PdfItinerary {
  readonly title: string;
  readonly countryNames: readonly string[];
  readonly startDate: string;
  readonly days: readonly PdfDay[];
  readonly summary: PdfSummary;
}

/**
 * ITN-28: split one logical line into printed lines of at most `pdfLineWidth` characters. Continuations start with
 * `continuationIndent`; words are kept whole where possible and a word longer than a line is cut.
 */
export function wrapLine(text: string, continuationIndent: string): string[] {
  const lines: string[] = [];
  let rest: string = text;
  let prefix: string = '';
  while (prefix.length + rest.length > pdfLineWidth) {
    const room: number = pdfLineWidth - prefix.length;
    const space: number = rest.lastIndexOf(' ', room);
    const cut: number = space > rest.length - rest.trimStart().length ? space : room;
    lines.push(`${prefix}${rest.slice(0, cut)}`);
    rest = rest.slice(cut).trimStart();
    prefix = continuationIndent;
  }
  lines.push(`${prefix}${rest}`);
  return lines;
}

function activityLines(activity: PdfActivity): string[] {
  const heading: string = `  ${activity.time === null ? '' : `${activity.time} `}${activity.name}${activity.cost === null ? '' : ` - ${activity.cost}`}`;
  return [...wrapLine(heading, '    '), ...wrapLine(`    ${activity.description}`, '    ')];
}

function dayLines(day: PdfDay): string[] {
  return [
    ...wrapLine(`Day ${day.number} - ${day.date} - ${day.cityName}`, '  '),
    ...(day.notes === null ? [] : wrapLine(`Notes: ${day.notes}`, '  ')),
    ...day.activities.flatMap(activityLines),
    ...day.budgets.flatMap((line: string): string[] => wrapLine(`  Budget: ${line}`, '    ')),
    ...day.transports.flatMap((line: string): string[] => wrapLine(`  Transport: ${line}`, '    ')),
    ...day.bookings.flatMap((line: string): string[] => wrapLine(`  Booking: ${line}`, '    ')),
    '',
  ];
}

/** ITN-28: the readable text of an itinerary export: header, every day in order, then the budget summary. */
export function itineraryPdfLines(itinerary: PdfItinerary): string[] {
  const summary: PdfSummary = itinerary.summary;
  return [
    ...wrapLine(itinerary.title, ''),
    ...wrapLine(`Countries: ${itinerary.countryNames.join(', ')}`, '  '),
    `Start date: ${itinerary.startDate}`,
    `Days: ${itinerary.days.length}`,
    '',
    ...itinerary.days.flatMap(dayLines),
    `Budget summary in ${summary.currency}`,
    `  Exchange rates of ${summary.rateDate.slice(0, 10)}${summary.usingCachedRates ? ' (last available rates)' : ''}`,
    ...summary.categories.map((entry: { readonly category: SummaryCategory; readonly amount: string }): string => `  ${entry.category}: ${entry.amount}`),
    `  Total: ${summary.total} ${summary.currency}`,
  ];
}

/**
 * ITN-28: a PDF string literal in WinAnsi (Latin-1 printable) encoding. Characters the standard Helvetica font cannot
 * show here (outside printable ASCII and U+00A0..U+00FF) are printed as "?".
 */
function pdfText(line: string): string {
  const printable: string = [...line].map((character: string): string => {
    const code: number = character.codePointAt(0) ?? 0;
    return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) ? character : '?';
  }).join('');
  return `(${printable.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')})`;
}

function pageContent(lines: readonly string[]): string {
  return ['BT', '/F1 10 Tf', '14 TL', '56 790 Td', ...lines.map((line: string): string => `${pdfText(line)} Tj T*`), 'ET'].join('\n');
}

/**
 * ITN-28: a multi-page A4 PDF with Helvetica text, built without a dependency (like the FLT-23 e-ticket). Each page holds
 * `pdfLinesPerPage` lines; the content is not compressed, so every printed line stays readable as text.
 */
export function textPdfDocument(lines: readonly string[]): Buffer {
  const pages: string[][] = [];
  for (let start: number = 0; start < Math.max(lines.length, 1); start += pdfLinesPerPage) pages.push(lines.slice(start, start + pdfLinesPerPage));
  // Objects: 1 catalog, 2 page tree, 3 font, then a page object and its content stream per page.
  const pageObjectNumber = (index: number): number => 4 + index * 2;
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_page: string[], index: number): string => `${pageObjectNumber(index)} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...pages.flatMap((page: string[], index: number): string[] => {
      const content: string = pageContent(page);
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageObjectNumber(index) + 1} 0 R >>`,
        `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
      ];
    }),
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
