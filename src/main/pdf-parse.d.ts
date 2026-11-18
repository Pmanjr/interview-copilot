// pdf-parse's package entry runs a self-test when loaded outside a plain require(),
// so the library file is imported directly.
declare module 'pdf-parse/lib/pdf-parse.js' {
  interface PdfData {
    text: string
    numpages: number
  }
  export default function pdfParse(data: Buffer): Promise<PdfData>
}
