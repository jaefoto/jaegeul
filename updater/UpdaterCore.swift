import AppKit
import CryptoKit
import Foundation
import Darwin

enum UpdateEstimate {
    static func remainingSeconds(fraction: Double, elapsed: TimeInterval) -> Int? {
        guard fraction.isFinite, elapsed.isFinite, fraction >= 0.01, fraction < 1, elapsed >= 2 else { return nil }
        let seconds = ceil(elapsed * (1 - fraction) / fraction)
        guard seconds.isFinite, seconds < Double(Int.max) else { return nil }
        return max(1, Int(seconds))
    }
    static func label(phase: String, fraction: Double, elapsed: TimeInterval) -> String {
        guard fraction.isFinite, (0...1).contains(fraction) else { return "\(phase) · 남은 시간 계산 중" }
        if fraction == 1 { return "\(phase) 마무리 중…" }
        let estimate = remainingSeconds(fraction: fraction, elapsed: elapsed).map { "약 \($0)초 남음" } ?? "남은 시간 계산 중"
        return "\(phase) \(Int(fraction * 100))% · \(estimate)"
    }
}

/// 이 업데이트 프로그램이 다루는 앱. 받은 파일은 서명된 업데이트 정보의 해시로 모두 대조하고, 아래 조건으로 한 번 더 확인한다.
enum UpdateIdentity {
    static let editor = "io.github.jaefoto.jaegeul"
    static let signer = "" // 로컬 서명에는 확인할 인증서가 없다.
}

struct UpdateFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}
struct FileRecord: Codable {
    let kind: String
    let size: Int64?
    let mode: Int?
    let sha256: String?
    let target: String?
}
struct PatchOperation: Decodable {
    let kind: String
    let path: String
    let payload: String?
    let payloadSha256: String?
    let target: String?
}
struct UpdateBase: Decodable {
    let files: [String: FileRecord]
    let operations: [PatchOperation]
}
struct UpdateManifest: Decodable {
    let format: Int
    let bundleId: String
    let targetVersion: String
    let targetFiles: [String: FileRecord]
    let targetDirectories: [String]
    let bases: [String: UpdateBase]
}

final class UpdaterCore {
    let manifest: UpdateManifest
    private let payload: URL
    private let fm = FileManager.default
    #if UPDATER_TEST
    var testRunning = false
    var testFault: String?
    #endif

    init(payload: URL) throws {
        self.payload = payload.standardizedFileURL
        manifest = try JSONDecoder().decode(UpdateManifest.self, from: Data(contentsOf: payload.appendingPathComponent("manifest.json")))
        guard manifest.format == 1, manifest.bundleId == UpdateIdentity.editor,
              manifest.targetVersion.range(of: "^[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}$", options: .regularExpression) != nil else {
            throw UpdateFailure(message: "업데이트 정보를 확인할 수 없습니다. 업데이트 파일을 다시 받아 주세요.")
        }
        for path in manifest.targetDirectories { try Self.validatePath(path) }
        for files in [manifest.targetFiles] + manifest.bases.values.map({ $0.files }) {
            for (path, item) in files {
                try Self.validatePath(path)
                switch item.kind {
                case "file":
                    guard let size = item.size, size >= 0, let mode = item.mode, mode >= 0, mode <= 0o777,
                          let hash = item.sha256, Self.validHash(hash) else { throw Self.invalidManifest() }
                case "symlink":
                    guard let link = item.target else { throw Self.invalidManifest() }
                    try Self.validateLink(link, at: path)
                default: throw Self.invalidManifest()
                }
            }
        }
        for base in manifest.bases.values {
            var seen = Set<String>()
            for op in base.operations {
                try Self.validatePath(op.path)
                guard seen.insert(op.path).inserted else { throw Self.invalidManifest() }
                switch op.kind {
                case "remove":
                    guard base.files[op.path] != nil, manifest.targetFiles[op.path] == nil else { throw Self.invalidManifest() }
                case "symlink":
                    guard let link = op.target, manifest.targetFiles[op.path]?.kind == "symlink",
                          manifest.targetFiles[op.path]?.target == link else { throw Self.invalidManifest() }
                    try Self.validateLink(link, at: op.path)
                case "replace", "bsdiff":
                    guard let blob = op.payload, let hash = op.payloadSha256, Self.validHash(hash),
                          manifest.targetFiles[op.path]?.kind == "file" else { throw Self.invalidManifest() }
                    try Self.validatePath(blob)
                    guard blob.hasPrefix("blobs/"), (op.kind != "bsdiff" || base.files[op.path]?.kind == "file") else { throw Self.invalidManifest() }
                default: throw Self.invalidManifest()
                }
            }
        }
    }

    private static func invalidManifest() -> UpdateFailure {
        UpdateFailure(message: "업데이트 파일의 구성이 올바르지 않습니다. 파일을 다시 받아 주세요.")
    }
    private static func validHash(_ hash: String) -> Bool {
        hash.count == 64 && hash.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
    }
    private static func validatePath(_ path: String) throws {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard !path.isEmpty, !path.utf8.contains(0), parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else {
            throw invalidManifest()
        }
    }
    private static func validateLink(_ link: String, at path: String) throws {
        guard !link.isEmpty, !link.hasPrefix("/"), !link.utf8.contains(0) else { throw invalidManifest() }
        var depth = path.split(separator: "/").count - 1
        for part in link.split(separator: "/") {
            if part == ".." { depth -= 1 } else if part != "." { depth += 1 }
            guard depth >= 0 else { throw invalidManifest() }
        }
    }
    private func noSymlinkAncestors(_ url: URL) throws {
        var cursor = url.standardizedFileURL
        while cursor.path != "/" {
            if let attrs = try? fm.attributesOfItem(atPath: cursor.path), attrs[.type] as? FileAttributeType == .typeSymbolicLink {
                // macOS stores temporary files behind these root-owned system links.
                // Foundation can shorten /private/var back to /var even after realpath.
                // Do not resolve arbitrary links: app, payload and user-folder aliases remain invalid.
                let systemTarget = ["/var": "private/var", "/tmp": "private/tmp"][cursor.path]
                guard let systemTarget,
                      (attrs[.ownerAccountID] as? NSNumber)?.uint32Value == 0,
                      try fm.destinationOfSymbolicLink(atPath: cursor.path) == systemTarget else {
                    throw UpdateFailure(message: "앱이나 폴더가 다른 위치를 가리키는 링크입니다. 실제 앱이 있는 폴더를 선택해 주세요.")
                }
            }
            cursor.deleteLastPathComponent()
        }
    }
    func installedVersion(at app: URL) throws -> String {
        try noSymlinkAncestors(app)
        guard app.pathExtension == "app", (try? fm.attributesOfItem(atPath: app.path)[.type] as? FileAttributeType) == .typeDirectory else {
            throw UpdateFailure(message: "업데이트할 재글 앱을 선택해 주세요.")
        }
        let infoURL = app.appendingPathComponent("Contents/Info.plist")
        try noSymlinkAncestors(infoURL)
        guard let info = NSDictionary(contentsOf: infoURL), info["CFBundleIdentifier"] as? String == manifest.bundleId,
              let version = info["CFBundleShortVersionString"] as? String else {
            throw UpdateFailure(message: "선택한 앱은 재글이 아닙니다.")
        }
        return version
    }
    func inspect(_ app: URL) throws -> String {
        let version = try installedVersion(at: app)
        if version == manifest.targetVersion { throw UpdateFailure(message: "이미 최신 버전 \(version)입니다. 업데이트할 필요가 없습니다.") }
        if version.compare(manifest.targetVersion, options: .numeric) == .orderedDescending {
            throw UpdateFailure(message: "설치된 \(version)은 이 업데이트보다 새 버전입니다. 이전 버전으로 덮어쓰지 않습니다.")
        }
        guard manifest.bases[version] != nil else {
            throw UpdateFailure(message: "\(version)은 이 패치의 지원 대상이 아닙니다. \(manifest.targetVersion) 전체 설치 파일을 사용해 주세요.")
        }
        return version
    }
    static func hash(_ url: URL) throws -> String {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        var digest = SHA256()
        while let data = try file.read(upToCount: 4 * 1024 * 1024), !data.isEmpty { digest.update(data: data) }
        return digest.finalize().map { String(format: "%02x", $0) }.joined()
    }
    func verify(_ app: URL, files: [String: FileRecord], onFileVerified: ((FileRecord) -> Void)? = nil) throws {
        try noSymlinkAncestors(app)
        var actual = Set<String>()
        func walk(_ directory: URL, prefix: String) throws {
            for url in try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
                let path = prefix + url.lastPathComponent
                let attrs = try fm.attributesOfItem(atPath: url.path)
                let type = attrs[.type] as? FileAttributeType
                if type == .typeDirectory { try walk(url, prefix: path + "/"); continue }
                guard let expected = files[path] else { throw mismatch(path) }
                actual.insert(path)
                if expected.kind == "symlink" {
                    guard type == .typeSymbolicLink, try fm.destinationOfSymbolicLink(atPath: url.path) == expected.target else { throw mismatch(path) }
                } else {
                    guard type == .typeRegular, (attrs[.size] as? NSNumber)?.int64Value == expected.size,
                          (attrs[.posixPermissions] as? NSNumber)?.intValue == expected.mode,
                          try Self.hash(url) == expected.sha256 else { throw mismatch(path) }
                }
                onFileVerified?(expected)
            }
        }
        try walk(app, prefix: "")
        guard actual == Set(files.keys) else { throw mismatch("앱 구성 파일") }
    }
    private func mismatch(_ path: String) -> UpdateFailure {
        UpdateFailure(message: "앱 파일이 배포본과 다르거나 손상되었습니다 (\(path)). 원본은 변경하지 않았습니다. 전체 설치 파일을 사용해 주세요.")
    }
    private func isRunning(_ app: URL) -> Bool {
        #if UPDATER_TEST
        if testRunning { return true }
        #endif
        return Self.isRunning(app)
    }
    static func isRunning(_ app: URL) -> Bool {
        NSRunningApplication.runningApplications(withBundleIdentifier: UpdateIdentity.editor).contains {
            $0.bundleURL.map { originalLocation($0).resolvingSymlinksInPath().path } == app.resolvingSymlinksInPath().path
        }
    }
    /// macOS는 내려받은 앱을 읽기 전용 임시 위치(AppTranslocation)에 연결해 열기도 한다. 연결한 원본이 실제 설치 위치다.
    static func originalLocation(_ app: URL) -> URL {
        var info = statfs()
        guard app.pathComponents.contains("AppTranslocation"), statfs(app.path, &info) == 0 else { return app }
        // 같은 이름의 일반 폴더에서는 연결 원본이 앱이 아니라 디스크 장치입니다.
        let source = withUnsafeBytes(of: &info.f_mntfromname) { String(bytes: $0.prefix { $0 != 0 }, encoding: .utf8) }
        guard let source, source.hasPrefix("/"), source.hasSuffix(".app") else { return app }
        return URL(fileURLWithPath: source)
    }
    private func requireStopped(_ app: URL) throws {
        guard !isRunning(app) else { throw UpdateFailure(message: "재글이 실행 중입니다. 문서를 저장하고 재글을 종료(Dock에서 우클릭 후 종료 클릭) 후 다시 시도해주세요.") }
    }
    @discardableResult static func run(_ executable: String, _ arguments: [String], output: URL? = nil) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable); process.arguments = arguments
        let errors = Pipe(); process.standardError = errors
        var handle: FileHandle?
        if let output {
            guard FileManager.default.createFile(atPath: output.path, contents: nil, attributes: [.posixPermissions: 0o600]) else {
                throw UpdateFailure(message: "임시 파일을 만들 수 없습니다. 폴더 권한과 여유 공간을 확인해 주세요.")
            }
            handle = try FileHandle(forWritingTo: output); process.standardOutput = handle
        } else { process.standardOutput = FileHandle.nullDevice }
        defer { try? handle?.close() }
        try process.run()
        let data = errors.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            let detail = String(data: data, encoding: .utf8) ?? ""
            throw UpdateFailure(message: "업데이트 파일 검사 또는 적용에 실패했습니다. \(detail.prefix(500))")
        }
        return String(data: data, encoding: .utf8) ?? ""
    }
    private func verifySignature(_ app: URL) throws {
        try Self.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R",
            "=identifier \"\(UpdateIdentity.editor)\"\(UpdateIdentity.signer)", app.path])
    }
    private func swap(_ a: URL, _ b: URL) throws {
        let result = a.path.withCString { from in b.path.withCString { to in renamex_np(from, to, UInt32(RENAME_SWAP)) } }
        guard result == 0 else { throw UpdateFailure(message: "앱을 교체하지 못했습니다 (\(errno)). 폴더의 쓰기 권한과 여유 공간을 확인해 주세요.") }
    }
    func apply(to app: URL, progress: (String) -> Void = { _ in }) throws -> String {
        try apply(to: app, onProgress: nil, progress: progress)
    }
    func apply(to app: URL, onProgress: ((Double) -> Void)?, progress: (String) -> Void = { _ in }) throws -> String {
        let app = app.standardizedFileURL
        let version = try inspect(app)
        let base = manifest.bases[version]!
        try requireStopped(app)
        // Approximate work by bytes actually verified, copied, patched, and signature-checked.
        // Per-file completion is measured; the resulting time is an estimate, not a deadline.
        func weight(_ item: FileRecord?) -> Double { max(1, Double(item?.size ?? 0)) }
        let baseWork = base.files.values.reduce(0.0) { $0 + weight($1) }
        let targetWork = manifest.targetFiles.values.reduce(0.0) { $0 + weight($1) }
        func patchWeight(_ op: PatchOperation) -> Double {
            weight(op.kind == "remove" ? base.files[op.path] : manifest.targetFiles[op.path])
        }
        let totalWork = baseWork * 3 + targetWork * 3 + base.operations.reduce(0.0) { $0 + patchWeight($1) } + 1
        var finishedWork = 0.0
        func advance(_ amount: Double) {
            finishedWork += amount
            onProgress?(min(finishedWork / totalWork, 0.999999))
        }
        let fileVerified: (FileRecord) -> Void = { advance(weight($0)) }
        onProgress?(0)
        progress("설치된 \(version) 파일을 확인하고 있습니다…")
        try verify(app, files: base.files, onFileVerified: fileVerified)
        try noSymlinkAncestors(payload)
        var checked = Set<String>()
        for op in base.operations {
            if let path = op.payload, checked.insert(path).inserted {
                let blob = payload.appendingPathComponent(path)
                try noSymlinkAncestors(blob)
                guard (try fm.attributesOfItem(atPath: blob.path)[.type] as? FileAttributeType) == .typeRegular,
                      try Self.hash(blob) == op.payloadSha256 else { throw Self.invalidManifest() }
            }
        }
        let parent = app.deletingLastPathComponent()
        let transaction = parent.appendingPathComponent(".재글-update-\(UUID().uuidString)")
        try fm.createDirectory(at: transaction, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        var preserveForRecovery = false
        defer { if !preserveForRecovery { try? fm.removeItem(at: transaction) } }
        let stage = transaction.appendingPathComponent(app.lastPathComponent)
        progress("\(version)에 맞는 업데이트를 준비하고 있습니다…")
        try fm.copyItem(at: app, to: stage)
        advance(baseWork)
        for op in base.operations {
            let destination = stage.appendingPathComponent(op.path)
            try noSymlinkAncestors(destination.deletingLastPathComponent())
            if op.kind == "remove" { try fm.removeItem(at: destination); advance(patchWeight(op)); continue }
            try fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            if op.kind == "symlink" {
                if (try? fm.attributesOfItem(atPath: destination.path)) != nil { try fm.removeItem(at: destination) }
                try fm.createSymbolicLink(atPath: destination.path, withDestinationPath: op.target!)
            } else {
                let output = transaction.appendingPathComponent("patch-output")
                let blob = payload.appendingPathComponent(op.payload!)
                if op.kind == "replace" { try Self.run("/usr/bin/gzip", ["-dc", blob.path], output: output) }
                else { try Self.run("/usr/bin/bspatch", [destination.path, output.path, blob.path]) }
                let expected = manifest.targetFiles[op.path]!
                guard (try fm.attributesOfItem(atPath: output.path)[.size] as? NSNumber)?.int64Value == expected.size,
                      try Self.hash(output) == expected.sha256 else { throw Self.invalidManifest() }
                try fm.setAttributes([.posixPermissions: expected.mode!], ofItemAtPath: output.path)
                if (try? fm.attributesOfItem(atPath: destination.path)) != nil { try fm.removeItem(at: destination) }
                try fm.moveItem(at: output, to: destination)
            }
            advance(patchWeight(op))
        }
        // Old helper bundle directories from the earliest supported versions must not remain.
        let targetDirectories = Set(manifest.targetDirectories)
        func removeEmptyDirectories(_ directory: URL, prefix: String = "") throws {
            for child in try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
                if try fm.attributesOfItem(atPath: child.path)[.type] as? FileAttributeType == .typeDirectory {
                    let path = prefix + child.lastPathComponent
                    try removeEmptyDirectories(child, prefix: path + "/")
                    if !targetDirectories.contains(path), try fm.contentsOfDirectory(atPath: child.path).isEmpty { try fm.removeItem(at: child) }
                }
            }
        }
        try removeEmptyDirectories(stage)
        for path in manifest.targetDirectories {
            let directory = stage.appendingPathComponent(path)
            try noSymlinkAncestors(directory)
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        progress("새 버전의 파일과 서명을 검사하고 있습니다…")
        try verify(stage, files: manifest.targetFiles, onFileVerified: fileVerified)
        guard try installedVersion(at: stage) == manifest.targetVersion else { throw Self.invalidManifest() }
        try verifySignature(stage)
        advance(targetWork)
        progress("앱을 교체하기 전에 설치 상태를 다시 확인하고 있습니다…")
        try verify(app, files: base.files, onFileVerified: fileVerified)
        try requireStopped(app)
        #if UPDATER_TEST
        if testFault == "beforeSwap" { throw UpdateFailure(message: "TEST beforeSwap") }
        #endif
        try swap(stage, app)
        do {
            #if UPDATER_TEST
            if testFault == "afterSwap" { throw UpdateFailure(message: "TEST afterSwap") }
            #endif
            try verifySignature(app)
            advance(targetWork)
        } catch {
            do { try swap(stage, app) }
            catch {
                preserveForRecovery = true
                throw UpdateFailure(message: "교체 중 오류가 발생해 자동 복구하지 못했습니다. 복구용 원본 위치: \(stage.path)")
            }
            throw error
        }
        progress("업데이트를 마쳤습니다. 임시 파일을 정리하고 있습니다…")
        do { try fm.removeItem(at: transaction) }
        catch {
            preserveForRecovery = true
            throw UpdateFailure(message: "\(manifest.targetVersion) 업데이트는 완료했지만 임시 파일을 지우지 못했습니다. Finder에서 이 폴더를 삭제해 주세요: \(transaction.path)")
        }
        onProgress?(1)
        return version
    }
}
