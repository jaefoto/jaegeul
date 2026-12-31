import CryptoKit
import Darwin
import Foundation

/// 1.2.0: CPU-specific feeds. A thin app keeps its own CPU type; a universal app (0.8.6 and older)
/// moves to the type of this Mac. Updaters 1.1.0 and older keep reading the shared /updates/stable.json.
enum UpdateChannel {
    static func of(app: URL) -> String {
        if let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist")),
           let name = info["CFBundleExecutable"] as? String,
           let handle = try? FileHandle(forReadingFrom: app.appendingPathComponent("Contents/MacOS").appendingPathComponent(name)) {
            defer { try? handle.close() }
            if let header = try? handle.read(upToCount: 8), header.count == 8,
               header.withUnsafeBytes({ $0.loadUnaligned(as: UInt32.self) }) == 0xFEEDFACF { // thin 64-bit Mach-O
                return header.withUnsafeBytes({ $0.loadUnaligned(fromByteOffset: 4, as: UInt32.self) }) == 0x0100000C ? "arm64" : "x86_64"
            }
        }
        var arm64: Int32 = 0, size = MemoryLayout<Int32>.size
        return sysctlbyname("hw.optional.arm64", &arm64, &size, nil, 0) == 0 && arm64 == 1 ? "arm64" : "x86_64"
    }
}

struct UpdateArtifact: Decodable {
    let url: String
    let size: Int64
    let sha256: String
}
struct RemoteRelease: Decodable {
    let schema: Int
    let version: String
    let minimumSystemVersion: String
    let artifact: UpdateArtifact
    let history: [ReleaseNote]
    let supportedVersions: [String]
}
struct UpdateConfiguration: Decodable {
    let feedURL: String
    let publicKey: String
}

final class UpdateService {
    private let configuration: UpdateConfiguration
    init(configuration: UpdateConfiguration) { self.configuration = configuration }
    convenience init(configurationURL: URL) throws {
        do {
            let configuration = try JSONDecoder().decode(UpdateConfiguration.self, from: Data(contentsOf: configurationURL))
            _ = try Self.endpoint(configuration.feedURL, feed: true)
            _ = try Self.publicKey(configuration)
            self.init(configuration: configuration)
        } catch {
            throw UpdateFailure(message: "업데이트 서버 설정을 읽을 수 없습니다. 업데이트 앱을 다시 받아 주세요.")
        }
    }

    /// The same signed configuration pointed at the feed beside it for one CPU type.
    func channel(_ name: String) throws -> UpdateService {
        guard ["arm64", "x86_64"].contains(name), let base = URL(string: configuration.feedURL),
              let feed = URL(string: "\(name)/stable.json", relativeTo: base)?.absoluteURL else { throw Self.invalid() }
        let configuration = UpdateConfiguration(feedURL: feed.absoluteString, publicKey: configuration.publicKey)
        _ = try Self.endpoint(configuration.feedURL, feed: true)
        return UpdateService(configuration: configuration)
    }

    func check() async throws -> RemoteRelease {
        let endpoint = try Self.endpoint(configuration.feedURL, feed: true)
        _ = try Self.publicKey(configuration)
        let file = try await fetch(endpoint, maximum: 128 * 1024, requestTimeout: 8, resourceTimeout: 15)
        defer { try? FileManager.default.removeItem(at: file) }
        return try Self.verifyEnvelope(Data(contentsOf: file), configuration: configuration)
    }

    func download(_ release: RemoteRelease, to destination: URL, progress: @escaping (Double) -> Void) async throws {
        try Self.validate(release, configuration: configuration)
        guard destination.isFileURL, !FileManager.default.fileExists(atPath: destination.path) else {
            throw UpdateFailure(message: "다운로드할 임시 파일 위치를 사용할 수 없습니다. 업데이트 앱을 다시 실행해 주세요.")
        }
        let file = try await fetch(URL(string: release.artifact.url)!, maximum: release.artifact.size,
                                   requestTimeout: 30, resourceTimeout: 1800, progress: progress)
        defer { try? FileManager.default.removeItem(at: file) }
        try Task.checkCancellation()
        try Self.verifyDownload(file, artifact: release.artifact)
        do { try FileManager.default.moveItem(at: file, to: destination) }
        catch { throw UpdateFailure(message: "받은 업데이트 파일을 저장하지 못했습니다. 여유 공간과 폴더 권한을 확인해 주세요.") }
        progress(1)
    }

    private func fetch(_ url: URL, maximum: Int64, requestTimeout: TimeInterval, resourceTimeout: TimeInterval,
                       progress: @escaping (Double) -> Void = { _ in }) async throws -> URL {
        let transfer = UpdateDownload(url: url, maximum: maximum, requestTimeout: requestTimeout,
                                      resourceTimeout: resourceTimeout, progress: progress)
        do {
            return try await withTaskCancellationHandler(operation: { try await transfer.run() }, onCancel: { transfer.cancel() })
        } catch let error as UpdateFailure { throw error }
        catch {
            if Task.isCancelled { throw CancellationError() }
            if (error as? URLError)?.code == .timedOut {
                throw UpdateFailure(message: "업데이트 서버의 응답 시간이 초과되었습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.")
            }
            throw UpdateFailure(message: "업데이트 서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.")
        }
    }

    private struct Envelope: Decodable {
        let payload: String
        let signature: String
    }
    private static func invalid() -> UpdateFailure {
        UpdateFailure(message: "업데이트 정보가 올바르지 않습니다. 잠시 후 다시 확인해 주세요.")
    }
    private static func endpoint(_ text: String, feed: Bool = false) throws -> URL {
        guard let parts = URLComponents(string: text), parts.scheme == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.percentEncodedPath.hasPrefix("/updates/"), !parts.percentEncodedPath.contains("%"),
              (!feed || ["/updates/stable.json", "/updates/arm64/stable.json", "/updates/x86_64/stable.json"].contains(parts.percentEncodedPath)),
              !parts.path.split(separator: "/").contains(".."), let url = parts.url else { throw invalid() }
        return url
    }
    private static func publicKey(_ configuration: UpdateConfiguration) throws -> Curve25519.Signing.PublicKey {
        guard let data = Data(base64Encoded: configuration.publicKey), data.count == 32,
              let key = try? Curve25519.Signing.PublicKey(rawRepresentation: data) else { throw invalid() }
        return key
    }
    private static func version(_ value: String, system: Bool = false) -> [Int]? {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard system ? (2...3).contains(parts.count) : parts.count == 3 else { return nil }
        let numbers = parts.compactMap { part -> Int? in
            guard !part.isEmpty, part.count <= 6, part.utf8.allSatisfy({ (48...57).contains($0) }),
                  let number = Int(part), String(number) == part else { return nil }
            return number
        }
        return numbers.count == parts.count ? numbers : nil
    }
    private static func validate(_ release: RemoteRelease, configuration: UpdateConfiguration) throws {
        let feed = try endpoint(configuration.feedURL, feed: true)
        let artifact = try endpoint(release.artifact.url)
        guard release.schema == 1, let target = version(release.version),
              version(release.minimumSystemVersion, system: true) != nil,
              artifact.host?.lowercased() == feed.host?.lowercased(), artifact.port == feed.port,
              artifact.path == feed.deletingLastPathComponent().path + "/\(release.version)/payload.zip",
              release.artifact.size > 0, release.artifact.size <= 2 * 1024 * 1024 * 1024,
              release.artifact.sha256.count == 64,
              release.artifact.sha256.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              !release.supportedVersions.isEmpty, release.supportedVersions.count <= 2000,
              Set(release.supportedVersions).count == release.supportedVersions.count,
              release.supportedVersions.allSatisfy({ value in
                  guard let numbers = version(value) else { return false }
                  return numbers.lexicographicallyPrecedes(target)
              }), !release.history.isEmpty, release.history.count <= 100,
              Set(release.history.map(\.version)).count == release.history.count,
              release.history.contains(where: { $0.version == release.version }) else { throw invalid() }
        for entry in release.history {
            guard let numbers = version(entry.version), !target.lexicographicallyPrecedes(numbers),
                  !entry.notes.isEmpty, entry.notes.count <= 20,
                  entry.notes.allSatisfy({ note in
                      !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && note.utf16.count <= 1000 &&
                      !note.unicodeScalars.contains { $0.value < 9 || (11...31).contains($0.value) || $0.value == 127 }
                  }) else { throw invalid() }
        }
    }
    static func verifyEnvelope(_ data: Data, configuration: UpdateConfiguration) throws -> RemoteRelease {
        _ = try endpoint(configuration.feedURL, feed: true)
        let key = try publicKey(configuration)
        guard data.count <= 128 * 1024, let envelope = try? JSONDecoder().decode(Envelope.self, from: data),
              let payload = Data(base64Encoded: envelope.payload), payload.count <= 64 * 1024,
              let signature = Data(base64Encoded: envelope.signature), signature.count == 64 else { throw invalid() }
        guard key.isValidSignature(signature, for: payload) else {
            throw UpdateFailure(message: "업데이트 정보의 서명을 확인할 수 없습니다. 파일을 적용하지 않았습니다.")
        }
        guard let release = try? JSONDecoder().decode(RemoteRelease.self, from: payload) else { throw invalid() }
        try validate(release, configuration: configuration)
        return release
    }
    static func verifyDownload(_ file: URL, artifact: UpdateArtifact) throws {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: file.path),
              attributes[.type] as? FileAttributeType == .typeRegular,
              (attributes[.size] as? NSNumber)?.int64Value == artifact.size,
              (try? UpdaterCore.hash(file)) == artifact.sha256 else {
            throw UpdateFailure(message: "받은 업데이트 파일의 크기나 내용이 다릅니다. 파일을 적용하지 않았습니다. 다시 시도해 주세요.")
        }
    }
}

// The delegate queue serializes transfer state. Only cancellation crosses queues.
private final class UpdateDownload: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let url: URL
    private let maximum: Int64
    private let requestTimeout: TimeInterval
    private let resourceTimeout: TimeInterval
    private let progress: (Double) -> Void
    private let lock = NSLock()
    private var task: URLSessionDownloadTask?
    private var cancelled = false
    private var continuation: CheckedContinuation<URL, Error>?
    private var session: URLSession?
    private var downloaded: URL?
    private var failure: Error?

    init(url: URL, maximum: Int64, requestTimeout: TimeInterval, resourceTimeout: TimeInterval,
         progress: @escaping (Double) -> Void) {
        self.url = url; self.maximum = maximum; self.requestTimeout = requestTimeout
        self.resourceTimeout = resourceTimeout; self.progress = progress
    }
    func run() async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = requestTimeout
            configuration.timeoutIntervalForResource = resourceTimeout
            configuration.urlCache = nil; configuration.httpCookieStorage = nil; configuration.httpShouldSetCookies = false
            let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1
            let session = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
            self.session = session
            let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: requestTimeout)
            let task = session.downloadTask(with: request)
            lock.lock(); self.task = task; let cancelNow = cancelled; lock.unlock()
            if cancelNow { task.cancel() }
            task.resume()
        }
    }
    func cancel() {
        lock.lock(); cancelled = true; let current = task; lock.unlock()
        current?.cancel()
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        failure = UpdateFailure(message: "업데이트 서버가 다른 주소로 연결하려고 하여 중단했습니다. 잠시 후 다시 시도해 주세요.")
        completionHandler(nil); task.cancel()
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard totalBytesWritten <= maximum, totalBytesExpectedToWrite <= maximum else {
            failure = UpdateFailure(message: "업데이트 파일이 안내된 크기보다 커서 다운로드를 중단했습니다.")
            downloadTask.cancel(); return
        }
        progress(min(1, Double(totalBytesWritten) / Double(maximum)))
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard failure == nil else { return }
        guard let response = downloadTask.response as? HTTPURLResponse, response.statusCode == 200,
              response.url == url else {
            failure = UpdateFailure(message: "업데이트 서버에서 파일을 받지 못했습니다. 잠시 후 다시 시도해 주세요.")
            return
        }
        do {
            let size = (try FileManager.default.attributesOfItem(atPath: location.path)[.size] as? NSNumber)?.int64Value ?? -1
            guard size >= 0, size <= maximum else {
                throw UpdateFailure(message: "업데이트 파일이 안내된 크기보다 커서 다운로드를 중단했습니다.")
            }
            let saved = FileManager.default.temporaryDirectory.appendingPathComponent("jaegeul-update-\(UUID().uuidString)")
            try FileManager.default.moveItem(at: location, to: saved)
            downloaded = saved
        } catch {
            failure = (error as? UpdateFailure) ?? UpdateFailure(message: "업데이트 임시 파일을 저장하지 못했습니다. 디스크 여유 공간을 확인해 주세요.")
        }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let continuation else { return }
        self.continuation = nil
        session.finishTasksAndInvalidate()
        if let error = failure ?? error {
            if let downloaded { try? FileManager.default.removeItem(at: downloaded) }
            continuation.resume(throwing: error)
        } else if let downloaded { continuation.resume(returning: downloaded) }
        else { continuation.resume(throwing: UpdateFailure(message: "업데이트 파일을 받지 못했습니다. 다시 시도해 주세요.")) }
    }
}
