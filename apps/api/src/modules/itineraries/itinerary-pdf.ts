import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { jsPDF } from 'jspdf';
import { ApiException } from '../../platform/http';
import type { SummaryCategory } from './budget-summary';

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

/** Preserve explicit paragraph breaks; the PDF library wraps each line using actual glyph widths. */
function textLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/u);
}

function activityLines(activity: PdfActivity): string[] {
  const heading: string = `  ${activity.time === null ? '' : `${activity.time} `}${activity.name}${activity.cost === null ? '' : ` - ${activity.cost}`}`;
  return [...textLines(heading), ...textLines(`    ${activity.description}`)];
}

function dayLines(day: PdfDay): string[] {
  return [
    ...textLines(`Day ${day.number} - ${day.date} - ${day.cityName}`),
    ...(day.notes === null ? [] : textLines(`Notes: ${day.notes}`)),
    ...day.activities.flatMap(activityLines),
    ...day.budgets.flatMap((line: string): string[] => textLines(`  Budget: ${line}`)),
    ...day.transports.flatMap((line: string): string[] => textLines(`  Transport: ${line}`)),
    ...day.bookings.flatMap((line: string): string[] => textLines(`  Booking: ${line}`)),
    '',
  ];
}

/** ITN-28: the readable text of an itinerary export: header, every day in order, then the budget summary. */
export function itineraryPdfLines(itinerary: PdfItinerary): string[] {
  const summary: PdfSummary = itinerary.summary;
  return [
    ...textLines(itinerary.title),
    ...textLines(`Countries: ${itinerary.countryNames.join(', ')}`),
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

/** The embedded TTF cmap exposed by jsPDF after addFont; missing glyph zero is not printable. */
interface UnicodeFontMetadata {
  readonly cmap: { readonly unicode: { readonly codeMap: Readonly<Record<number, number>> } };
}

/** Reject characters the bundled font cannot print instead of silently omitting or replacing itinerary content. */
function assertPrintableCharacters(document: jsPDF, lines: readonly string[]): void {
  const metadata: UnicodeFontMetadata = document.getFont().metadata as UnicodeFontMetadata;
  for (const line of lines) {
    for (const character of document.processArabic(line)) {
      const codePoint: number = character.codePointAt(0)!;
      if (metadata.cmap.unicode.codeMap[codePoint] === undefined || metadata.cmap.unicode.codeMap[codePoint] === 0) {
        throw new ApiException(400, 'PDF_CHARACTER_UNSUPPORTED', `The PDF font cannot print U+${codePoint.toString(16).toUpperCase()}; remove that character before exporting`);
      }
    }
  }
}

/**
 * ITN-28: A4 PDF with an embedded, licensed DejaVu Sans font. jsPDF handles Unicode text, Arabic shaping and bidi
 * ordering; Latin, Greek, Cyrillic, Hebrew and Arabic do not depend on fonts installed on the server or viewer.
 * Unsupported glyphs fail explicitly. The library wraps text using the font's real glyph widths.
 */
export async function textPdfDocument(lines: readonly string[]): Promise<Buffer> {
  const font: Buffer = await readFile(resolve(__dirname, '../../../assets/fonts/DejaVuSans.ttf'));
  const document: jsPDF = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4', putOnlyUsedFonts: true });
  document.addFileToVFS('DejaVuSans.ttf', font.toString('base64'));
  document.addFont('DejaVuSans.ttf', 'DejaVu Sans', 'normal');
  document.setFont('DejaVu Sans', 'normal');
  document.setFontSize(10);
  assertPrintableCharacters(document, lines);
  let y: number = 56;
  for (const line of lines) {
    const wrapped: string[] = line === '' ? [''] : document.splitTextToSize(line, 483) as string[];
    for (const part of wrapped) {
      if (y > 784) { document.addPage(); y = 56; }
      document.text(part, 56, y, { isInputVisual: false, isOutputVisual: true, isInputRtl: false, isOutputRtl: false });
      y += 14;
    }
  }
  return Buffer.from(document.output('arraybuffer'));
}
