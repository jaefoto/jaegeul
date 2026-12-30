import AppKit
import Foundation

let arguments = CommandLine.arguments
if arguments[1] == "bookmark" {
    let target = URL(fileURLWithPath: arguments[2])
    let data = try target.bookmarkData(options: [.suitableForBookmarkFile], includingResourceValuesForKeys: nil, relativeTo: nil)
    try data.write(to: URL(fileURLWithPath: arguments[3]))
} else {
    let directory = URL(fileURLWithPath: arguments[2], isDirectory: true)
    let applications = URL(fileURLWithPath: "/Applications", isDirectory: true)
    let alias = directory.appendingPathComponent("응용 프로그램")
    let bookmark = try applications.bookmarkData(options: [.suitableForBookmarkFile], includingResourceValuesForKeys: nil, relativeTo: nil)
    try URL.writeBookmarkData(bookmark, to: alias)
    guard NSWorkspace.shared.setIcon(NSWorkspace.shared.icon(forFile: "/Applications"), forFile: alias.path, options: []) else {
        throw NSError(domain: "Cannot set Applications alias icon", code: 1)
    }
}
