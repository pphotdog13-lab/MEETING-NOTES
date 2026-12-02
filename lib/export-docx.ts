// 會議紀錄（Markdown）→ Word 檔（.docx）。只在瀏覽器按「下載 Word」時才載入。
// 支援：標題、段落（粗體／斜體／行內程式碼）、條列與編號（含巢狀）、表格、引言、分隔線。

import type { Blockquote, List, PhrasingContent, RootContent, Table as MdTable } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";

const FONT = { ascii: "Calibri", hAnsi: "Calibri", eastAsia: "Microsoft JhengHei" };
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4];

interface RunStyle {
  bold?: boolean;
  italics?: boolean;
  code?: boolean;
}

function runs(nodes: PhrasingContent[], style: RunStyle = {}): TextRun[] {
  const out: TextRun[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case "text":
        out.push(new TextRun({ text: n.value, bold: style.bold, italics: style.italics }));
        break;
      case "strong":
        out.push(...runs(n.children, { ...style, bold: true }));
        break;
      case "emphasis":
        out.push(...runs(n.children, { ...style, italics: true }));
        break;
      case "inlineCode":
        out.push(new TextRun({ text: n.value, font: "Consolas", bold: style.bold }));
        break;
      case "break":
        out.push(new TextRun({ text: "", break: 1 }));
        break;
      case "link":
        out.push(...runs(n.children, style));
        break;
      case "delete":
        out.push(...runs(n.children, style));
        break;
      default:
        if ("value" in n && typeof n.value === "string") out.push(new TextRun({ text: n.value }));
    }
  }
  return out;
}

function listParagraphs(list: List, level: number): Paragraph[] {
  const out: Paragraph[] = [];
  for (const item of list.children) {
    let first = true;
    for (const child of item.children) {
      if (child.type === "paragraph") {
        const checkbox = first && item.checked != null ? [new TextRun({ text: item.checked ? "☑ " : "☐ " })] : [];
        out.push(
          new Paragraph({
            children: [...checkbox, ...runs(child.children)],
            ...(list.ordered
              ? { numbering: { reference: "numbered", level: Math.min(level, 3) } }
              : { bullet: { level: Math.min(level, 3) } }),
          }),
        );
        first = false;
      } else if (child.type === "list") {
        out.push(...listParagraphs(child, level + 1));
      }
    }
  }
  return out;
}

function table(t: MdTable): Table {
  const border = { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" };
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
    rows: t.children.map(
      (row, r) =>
        new TableRow({
          tableHeader: r === 0,
          children: row.children.map(
            (cell) =>
              new TableCell({
                shading: r === 0 ? { type: ShadingType.CLEAR, fill: "F2F2F2", color: "auto" } : undefined,
                margins: { top: 60, bottom: 60, left: 100, right: 100 },
                children: [new Paragraph({ children: runs(cell.children, { bold: r === 0 }) })],
              }),
          ),
        }),
    ),
  });
}

function blocks(nodes: RootContent[]): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case "heading":
        out.push(new Paragraph({ heading: HEADINGS[Math.min(n.depth, 4) - 1], children: runs(n.children) }));
        break;
      case "paragraph":
        out.push(new Paragraph({ children: runs(n.children), spacing: { after: 120 } }));
        break;
      case "list":
        out.push(...listParagraphs(n, 0));
        break;
      case "table":
        out.push(table(n), new Paragraph({ children: [] }));
        break;
      case "blockquote":
        out.push(...blocks((n as Blockquote).children));
        break;
      case "code":
        for (const line of n.value.split("\n")) out.push(new Paragraph({ children: [new TextRun({ text: line, font: "Consolas" })] }));
        break;
      case "thematicBreak":
        out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "BFBFBF", space: 1 } }, children: [] }));
        break;
    }
  }
  return out;
}

export async function markdownToDocx(markdown: string, title: string): Promise<Blob> {
  const tree = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const doc = new Document({
    title,
    creator: "meeting-notes",
    styles: {
      default: {
        document: { run: { font: FONT, size: 22 } },
        heading1: { run: { font: FONT, size: 36, bold: true }, paragraph: { spacing: { after: 200 } } },
        heading2: { run: { font: FONT, size: 28, bold: true, color: "2F5D50" }, paragraph: { spacing: { before: 240, after: 120 } } },
        heading3: { run: { font: FONT, size: 24, bold: true }, paragraph: { spacing: { before: 160, after: 80 } } },
      },
    },
    numbering: {
      config: [
        {
          reference: "numbered",
          levels: [0, 1, 2, 3].map((level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ children: blocks(tree.children) }],
  });
  return Packer.toBlob(doc);
}
