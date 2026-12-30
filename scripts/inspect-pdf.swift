import Foundation
import AppKit
import PDFKit

// Bounded reading-order oracle for horizontal, single-column text. PDFKit can
// list same-baseline fallback-font runs out of x order. Keep every positioned
// grapheme, then group baselines within 0.5 PDF points and sort each row by x.
func readingText(_ page: PDFPage) -> String {
    struct Glyph { let text: String; let range: NSRange; let box: CGRect }
    let text = page.string ?? ""
    var glyphs: [Glyph] = []
    text.enumerateSubstrings(in: text.startIndex..<text.endIndex, options: .byComposedCharacterSequences) { value, range, _, _ in
        guard let value else { return }
        // PDFKit's inferred line/tab separators have no stable glyph position.
        // Reconstruct rows below; preserve positioned ordinary spaces.
        if value.unicodeScalars.allSatisfy({ [9, 10, 12, 13].contains($0.value) }) { return }
        let utf16Range = NSRange(range, in: text)
        let box = page.selection(for: utf16Range)?.bounds(for: page)
        guard let box, !box.isEmpty, !box.isNull,
              box.minX.isFinite, box.minY.isFinite, box.width.isFinite, box.height.isFinite else {
            if value.unicodeScalars.allSatisfy({ [9, 10, 12, 13, 32].contains($0.value) }) { return }
            fatalError("PDF character has no finite position at UTF-16 range \(utf16Range)")
        }
        glyphs.append(Glyph(text: value, range: utf16Range, box: box))
    }
    glyphs.sort {
        if $0.box.minY != $1.box.minY { return $0.box.minY > $1.box.minY }
        if $0.box.minX != $1.box.minX { return $0.box.minX < $1.box.minX }
        return $0.range.location < $1.range.location
    }
    var lines: [(y: CGFloat, glyphs: [Glyph])] = []
    for glyph in glyphs {
        if let last = lines.indices.last, abs(lines[last].y - glyph.box.minY) <= 0.5 {
            lines[last].glyphs.append(glyph)
        } else {
            lines.append((y: glyph.box.minY, glyphs: [glyph]))
        }
    }
    return lines.map { line in
        line.glyphs.sorted {
            if $0.box.minX != $1.box.minX { return $0.box.minX < $1.box.minX }
            return $0.range.location < $1.range.location
        }.map(\.text).joined()
    }.joined(separator: "\n")
}

guard CommandLine.arguments.count == 2,
      let document = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1])) else {
    fatalError("Expected a readable PDF path")
}
let pages = (0..<document.pageCount).map { index -> [String: Any] in
    let page = document.page(at: index)!
    let box = page.bounds(for: .mediaBox)
    var fontSizes = Set<Double>()
    if let text = page.attributedString {
        text.enumerateAttribute(.font, in: NSRange(location: 0, length: text.length)) { value, _, _ in
            if let font = value as? NSFont { fontSizes.insert(font.pointSize) }
        }
    }
    return ["number": index + 1, "width": box.width, "height": box.height, "text": page.string ?? "", "readingText": readingText(page), "fontSizes": fontSizes.sorted()]
}
let json = try JSONSerialization.data(withJSONObject: ["pages": document.pageCount, "pageDetails": pages], options: [.sortedKeys])
FileHandle.standardOutput.write(json)
