/**
 * Gerador de PDF mínimo, sem dependência nova, para os documentos do cliente
 * (proposta/OS no layout dos modelos v2). A4, Helvetica (fonte padrão do PDF,
 * sem embutir arquivo), WinAnsi para acentos do pt-BR.
 *
 * Não é um motor de layout geral: só o suficiente para cabeçalho, seções,
 * parágrafos com quebra de linha, tabelas simples e caixas de total.
 */

export const PDF_PAGE_WIDTH = 595.28;
export const PDF_PAGE_HEIGHT = 841.89;

export interface PdfColor {
  r: number;
  g: number;
  b: number;
}

export function hexColor(hex: string): PdfColor {
  const value = hex.replace('#', '');
  return {
    r: parseInt(value.slice(0, 2), 16) / 255,
    g: parseInt(value.slice(2, 4), 16) / 255,
    b: parseInt(value.slice(4, 6), 16) / 255,
  };
}

/** Caracteres fora do Latin-1 que aparecem nos textos pt-BR → WinAnsi. */
const WIN_ANSI_MAP: Record<string, string> = {
  '—': '\x97',
  '–': '\x96',
  '“': '\x93',
  '”': '\x94',
  '‘': '\x91',
  '’': '\x92',
  '•': '\x95',
  '…': '\x85',
  '✓': 'OK',
  '→': '->',
};

export function toWinAnsi(text: string): string {
  let out = '';
  for (const char of text) {
    if (WIN_ANSI_MAP[char] !== undefined) {
      out += WIN_ANSI_MAP[char];
    } else if (char.codePointAt(0)! <= 0xff) {
      out += char;
    } else {
      out += '?';
    }
  }
  return out;
}

function escapePdfText(text: string): string {
  return toWinAnsi(text).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Largura aproximada de texto Helvetica (unidades de 1/1000 em).
 * Suficiente para quebra de linha e alinhamento à direita nas tabelas.
 */
const CHAR_WIDTHS: Record<string, number> = {
  ' ': 278,
  i: 278,
  j: 278,
  l: 278,
  f: 278,
  t: 333,
  r: 333,
  I: 278,
  '.': 278,
  ',': 278,
  ':': 278,
  ';': 278,
  '(': 333,
  ')': 333,
  '-': 333,
  '/': 278,
  m: 833,
  w: 722,
  M: 833,
  W: 944,
  '@': 1015,
  '%': 889,
};

export function textWidth(text: string, fontSize: number, bold = false): number {
  let units = 0;
  for (const char of toWinAnsi(text)) {
    if (CHAR_WIDTHS[char] !== undefined) units += CHAR_WIDTHS[char];
    else if (char >= '0' && char <= '9') units += 556;
    else if (char >= 'A' && char <= 'Z') units += 667;
    else units += 556;
  }
  return (units / 1000) * fontSize * (bold ? 1.02 : 1);
}

export function wrapText(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (textWidth(candidate, fontSize, bold) <= maxWidth || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

export function truncateText(
  text: string,
  maxWidth: number,
  fontSize: number,
  bold = false,
): string {
  if (textWidth(text, fontSize, bold) <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && textWidth(`${out}...`, fontSize, bold) > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}...`;
}

function num(value: number): string {
  return Number(value.toFixed(2)).toString();
}

export class PdfDocument {
  private readonly pages: string[][] = [];
  private current: string[] = [];

  constructor(private readonly title: string) {
    this.pages.push(this.current);
  }

  get pageCount(): number {
    return this.pages.length;
  }

  newPage(): void {
    this.current = [];
    this.pages.push(this.current);
  }

  private push(op: string): void {
    this.current.push(op);
  }

  private fill(color: PdfColor): void {
    this.push(`${num(color.r)} ${num(color.g)} ${num(color.b)} rg`);
  }

  rect(x: number, y: number, width: number, height: number, color: PdfColor): void {
    this.fill(color);
    this.push(`${num(x)} ${num(y)} ${num(width)} ${num(height)} re f`);
  }

  line(x1: number, y1: number, x2: number, y2: number, color: PdfColor, width = 0.7): void {
    this.push(`${num(color.r)} ${num(color.g)} ${num(color.b)} RG`);
    this.push(`${num(width)} w`);
    this.push(`${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`);
  }

  text(
    x: number,
    y: number,
    text: string,
    options: { size?: number; bold?: boolean; color?: PdfColor } = {},
  ): void {
    const size = options.size ?? 9.5;
    this.fill(options.color ?? hexColor('#111827'));
    this.push(
      `BT /${options.bold ? 'F2' : 'F1'} ${num(size)} Tf ${num(x)} ${num(y)} Td (${escapePdfText(text)}) Tj ET`,
    );
  }

  textRight(
    xRight: number,
    y: number,
    text: string,
    options: { size?: number; bold?: boolean; color?: PdfColor } = {},
  ): void {
    const size = options.size ?? 9.5;
    this.text(xRight - textWidth(text, size, options.bold), y, text, options);
  }

  textCenter(
    xCenter: number,
    y: number,
    text: string,
    options: { size?: number; bold?: boolean; color?: PdfColor } = {},
  ): void {
    const size = options.size ?? 9.5;
    this.text(xCenter - textWidth(text, size, options.bold) / 2, y, text, options);
  }

  /** Serializa com xref byte a byte (Latin-1 = WinAnsi nos streams). */
  build(): Buffer {
    const objects: Buffer[] = [];
    const addObject = (body: string | Buffer): number => {
      objects.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
      return objects.length; // número do objeto (1-based)
    };

    // 1 catálogo, 2 páginas, 3/4 fontes; páginas e conteúdos em seguida.
    const pageObjectNumbers: number[] = [];
    const contentObjectNumbers: number[] = [];
    let nextObject = 5;
    for (let i = 0; i < this.pages.length; i += 1) {
      pageObjectNumbers.push(nextObject);
      contentObjectNumbers.push(nextObject + 1);
      nextObject += 2;
    }
    const infoObject = nextObject;

    addObject('<< /Type /Catalog /Pages 2 0 R >>');
    addObject(
      `<< /Type /Pages /Kids [${pageObjectNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${this.pages.length} >>`,
    );
    addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    addObject(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    );

    this.pages.forEach((ops, index) => {
      addObject(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(PDF_PAGE_WIDTH)} ${num(PDF_PAGE_HEIGHT)}] ` +
          `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjectNumbers[index]} 0 R >>`,
      );
      const stream = Buffer.from(ops.join('\n'), 'latin1');
      addObject(
        Buffer.concat([
          Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, 'latin1'),
          stream,
          Buffer.from('\nendstream', 'latin1'),
        ]),
      );
    });

    addObject(
      `<< /Title (${escapePdfText(this.title)}) /Producer (Inova TI CRM) /Creator (Inova TI CRM) >>`,
    );

    const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
    const offsets: number[] = [];
    let position = chunks[0].length;
    objects.forEach((body, index) => {
      offsets.push(position);
      const chunk = Buffer.concat([
        Buffer.from(`${index + 1} 0 obj\n`, 'latin1'),
        body,
        Buffer.from('\nendobj\n', 'latin1'),
      ]);
      chunks.push(chunk);
      position += chunk.length;
    });

    const xrefPosition = position;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) {
      xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
    }
    xref +=
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoObject} 0 R >>\n` +
      `startxref\n${xrefPosition}\n%%EOF\n`;
    chunks.push(Buffer.from(xref, 'latin1'));
    return Buffer.concat(chunks);
  }
}
