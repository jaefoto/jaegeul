import Foundation

enum AppLocationError: Error, LocalizedError {
    case shortcut, readOnly, translocated, wrongApp
    var errorDescription: String? {
        switch self {
        case .shortcut: return "바로가기나 심볼릭 링크 대신 실제 재글 앱을 지정해 주세요."
        case .readOnly: return "읽기 전용 위치의 앱은 업데이트할 수 없습니다. 재글을 응용 프로그램 폴더로 복사한 뒤 지정해 주세요."
        case .translocated: return "임시 실행 위치의 앱은 업데이트할 수 없습니다. 재글을 응용 프로그램 폴더로 옮긴 뒤 지정해 주세요."
        case .wrongApp: return "재글 앱이 아닙니다. 실제 재글 앱을 다시 지정해 주세요."
        }
    }
}

struct ReleaseNote: Codable {
    let version: String
    let notes: [String]
    let date: String?
    init(version: String, notes: [String], date: String? = nil) {
        self.version = version; self.notes = notes; self.date = date
    }
}
enum UpdatePresentation {
    private static func formattedDate(_ value: String) -> String? {
        let parts = value.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.map(\.count) == [4, 2, 2],
              parts.allSatisfy({ $0.utf8.allSatisfy { (48...57).contains($0) } }),
              let year = Int(parts[0]), year > 0, let month = Int(parts[1]), let day = Int(parts[2]) else { return nil }
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let expected = DateComponents(year: year, month: month, day: day)
        guard let date = calendar.date(from: expected),
              calendar.dateComponents([.year, .month, .day], from: date) == expected else { return nil }
        return "\(year)년 \(month)월 \(day)일"
    }
    static func notes(for installed: String?, history: [ReleaseNote], target: String) -> String {
        if let installed, installed.compare(target, options: .numeric) != .orderedAscending { return "" }
        let previous = installed.flatMap { $0.compare(target, options: .numeric) == .orderedAscending ? $0 : nil }
        let entries = history.filter {
            if let previous { return $0.version.compare(previous, options: .numeric) == .orderedDescending && $0.version.compare(target, options: .numeric) != .orderedDescending }
            return $0.version == target
        }.sorted { $0.version.compare($1.version, options: .numeric) == .orderedDescending }
        return entries.map { entry in
            let date = entry.date.flatMap(formattedDate).map { " (\($0))" } ?? ""
            return "버전 \(entry.version)\(date)\n" + entry.notes.map { "• " + $0 }.joined(separator: "\n")
        }.joined(separator: "\n\n")
    }
    static func installedApps(in directories: [URL], bundleId: String = UpdateIdentity.editor) -> [URL] {
        let fm = FileManager.default
        return directories.flatMap { directory in
            ((try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []).compactMap { try? validateApp($0, bundleId: bundleId) }.sorted {
                let left = $0.lastPathComponent == "재글.app", right = $1.lastPathComponent == "재글.app"
                return left != right ? left : $0.lastPathComponent < $1.lastPathComponent
            }
        }
    }
    static func validateApp(_ url: URL, bundleId: String = UpdateIdentity.editor) throws -> URL {
        let fm = FileManager.default, app = url
        guard url.isFileURL else { throw AppLocationError.wrongApp }
        if app.pathComponents.contains("AppTranslocation") { throw AppLocationError.translocated }
        if (try? app.resourceValues(forKeys: [.isAliasFileKey]).isAliasFile) == true { throw AppLocationError.shortcut }
        func rejectLinks(_ candidate: URL) throws {
            var current = candidate.standardizedFileURL
            while current.path != "/" {
                if let attrs = try? fm.attributesOfItem(atPath: current.path), attrs[.type] as? FileAttributeType == .typeSymbolicLink {
                    let systemTarget = ["/var": "private/var", "/tmp": "private/tmp"][current.path]
                    guard let systemTarget, (attrs[.ownerAccountID] as? NSNumber)?.uint32Value == 0,
                          try fm.destinationOfSymbolicLink(atPath: current.path) == systemTarget else { throw AppLocationError.shortcut }
                }
                current.deleteLastPathComponent()
            }
        }
        try rejectLinks(app)
        if (try? app.resourceValues(forKeys: [.volumeIsReadOnlyKey]).volumeIsReadOnly) == true { throw AppLocationError.readOnly }
        guard app.pathExtension == "app",
              (try? fm.attributesOfItem(atPath: app.path)[.type] as? FileAttributeType) == .typeDirectory else { throw AppLocationError.wrongApp }
        let infoURL = app.appendingPathComponent("Contents/Info.plist")
        try rejectLinks(infoURL)
        guard let info = NSDictionary(contentsOf: infoURL), info["CFBundleIdentifier"] as? String == bundleId,
              let version = info["CFBundleShortVersionString"] as? String,
              version.range(of: "^[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}$", options: .regularExpression) != nil,
              let executable = info["CFBundleExecutable"] as? String, !executable.isEmpty,
              executable != ".", executable != "..", !executable.contains("/") else { throw AppLocationError.wrongApp }
        let binary = app.appendingPathComponent("Contents/MacOS/\(executable)")
        try rejectLinks(binary)
        guard (try? fm.attributesOfItem(atPath: binary.path)[.type] as? FileAttributeType) == .typeRegular,
              fm.isExecutableFile(atPath: binary.path) else { throw AppLocationError.wrongApp }
        return app
    }
    static func discoverApp(in directories: [URL], updater: URL? = nil, registered: URL? = nil) -> URL? {
        if let updater {
            var container = updater.deletingLastPathComponent()
            while container.path != "/" {
                if container.pathExtension.lowercased() == "app", let app = try? validateApp(UpdaterCore.originalLocation(container)) { return app }
                container.deleteLastPathComponent()
            }
        }
        return installedApps(in: directories).first ?? registered.flatMap { try? validateApp($0) }
    }
}
