import AppKit
import Foundation

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let applications = URL(fileURLWithPath: "/Applications", isDirectory: true)
let alias = directory.appendingPathComponent("응용 프로그램")
let bookmark = try applications.bookmarkData(options: [.suitableForBookmarkFile], includingResourceValuesForKeys: nil, relativeTo: nil)
try URL.writeBookmarkData(bookmark, to: alias)
guard NSWorkspace.shared.setIcon(NSWorkspace.shared.icon(forFile: "/Applications"), forFile: alias.path, options: []) else {
    throw NSError(domain: "Cannot set Applications alias icon", code: 1)
}
