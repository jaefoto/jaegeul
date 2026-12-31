import AppKit
import Foundation
import UniformTypeIdentifiers

// Keep the view independent of app discovery, verification and file replacement.
@MainActor final class UpdateView: NSView {
    static let size = NSSize(width: 640, height: 548)
    static let compactSize = NSSize(width: 560, height: 220)
    let title = NSTextField(labelWithString: "")
    let version = NSTextField(labelWithString: "")
    let status = NSTextField(wrappingLabelWithString: "")
    let notes = NSTextView()
    let scroll = NSScrollView()
    // Keep the same bar style and position, but don't reuse an animated indicator.
    // AppKit can keep drawing its first frame after switching to determinate mode.
    private let activity = NSProgressIndicator()
    private let measured = NSProgressIndicator()
    var progress: NSProgressIndicator { activity.isHidden ? measured : activity }
    let action = NSButton(title: "업데이트", target: nil, action: nil)
    let refreshButton = NSButton(title: "다시 확인", target: nil, action: nil)
    private let heading = NSTextField(labelWithString: "업데이트 내용")
    private let support = NSTextField(wrappingLabelWithString: "문서와 설정은 유지됩니다. 이전 버전의 앱은 업데이트 후 삭제됩니다.")
    private let icon = NSImageView()
    private let symbol = NSImageView()
    private let spacer = NSView()
    private let details = NSStackView()
    private let buttons = NSStackView()

    init(image: NSImage?) {
        super.init(frame: NSRect(origin: .zero, size: Self.size))
        icon.image = image ?? NSImage(systemSymbolName: "arrow.down.app", accessibilityDescription: nil)
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.setAccessibilityElement(false)
        symbol.setAccessibilityElement(false)
        title.font = .systemFont(ofSize: 22, weight: .semibold)
        title.setAccessibilityIdentifier("update-title")
        version.font = .monospacedDigitSystemFont(ofSize: 15, weight: .medium)
        version.setAccessibilityIdentifier("update-version")
        let labels = NSStackView(views: [title, version])
        labels.orientation = .vertical; labels.alignment = .leading; labels.spacing = 5
        let header = NSStackView(views: [icon, labels])
        header.spacing = 14
        heading.font = .systemFont(ofSize: 15, weight: .semibold)
        scroll.borderType = .bezelBorder; scroll.hasVerticalScroller = true; scroll.autohidesScrollers = true
        notes.isEditable = false; notes.isSelectable = true; notes.isRichText = true
        notes.backgroundColor = .textBackgroundColor
        notes.textContainerInset = NSSize(width: 12, height: 12)
        notes.isVerticallyResizable = true; notes.isHorizontallyResizable = false
        notes.autoresizingMask = [.width]; notes.textContainer?.widthTracksTextView = true
        notes.setAccessibilityIdentifier("update-notes"); notes.setAccessibilityLabel("업데이트 내용")
        scroll.documentView = notes
        support.font = .systemFont(ofSize: 13)
        details.orientation = .vertical; details.alignment = .leading; details.spacing = 10
        for view in [heading, scroll, support] { details.addArrangedSubview(view) }

        status.font = .monospacedDigitSystemFont(ofSize: 14, weight: .medium)
        status.isSelectable = true; status.setAccessibilityIdentifier("update-status")
        let message = NSStackView(views: [symbol, status])
        message.alignment = .top; message.spacing = 8
        activity.style = .bar; activity.isIndeterminate = true
        activity.setAccessibilityIdentifier("update-activity")
        measured.style = .bar; measured.isIndeterminate = false
        measured.minValue = 0; measured.maxValue = 100
        measured.isDisplayedWhenStopped = true; measured.setAccessibilityIdentifier("update-progress")
        action.bezelStyle = .rounded; action.setAccessibilityIdentifier("update-action")
        refreshButton.bezelStyle = .rounded; refreshButton.setAccessibilityIdentifier("update-refresh")
        refreshButton.setAccessibilityHelp("설치된 재글과 최신 버전을 다시 확인합니다.")
        for view in [NSView(), refreshButton, action] { buttons.addArrangedSubview(view) }
        buttons.spacing = 10
        let stack = NSStackView(views: [header, details, spacer, message, activity, measured, buttons])
        stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 16
        stack.setCustomSpacing(8, after: message)
        stack.translatesAutoresizingMaskIntoConstraints = false; addSubview(stack)
        for view in [details, message, activity, measured, buttons] {
            view.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }
        for view in [title, version, heading, support, status, buttons] {
            view.setContentCompressionResistancePriority(.required, for: .vertical)
            view.setContentHuggingPriority(.required, for: .vertical)
        }
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -24),
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 22),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -20),
            header.widthAnchor.constraint(lessThanOrEqualTo: stack.widthAnchor),
            icon.widthAnchor.constraint(equalToConstant: 60), icon.heightAnchor.constraint(equalToConstant: 60),
            symbol.widthAnchor.constraint(equalToConstant: 20), symbol.heightAnchor.constraint(equalToConstant: 20),
            scroll.widthAnchor.constraint(equalTo: details.widthAnchor),
            support.widthAnchor.constraint(equalTo: details.widthAnchor),
            status.widthAnchor.constraint(equalTo: message.widthAnchor, constant: -28)
        ])
        checking(installed: nil)
    }
    required init?(coder: NSCoder) { nil }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        dirtyRect.fill()
    }

    func setNotes(_ text: String) {
        let content = NSMutableAttributedString()
        for (index, line) in text.components(separatedBy: "\n").enumerated() {
            let style = NSMutableParagraphStyle()
            style.lineSpacing = 3; style.paragraphSpacing = 5
            if line.hasPrefix("• ") { style.headIndent = 13 }
            let font = line.hasPrefix("버전 ") ? NSFont.systemFont(ofSize: 15, weight: .semibold) : NSFont.systemFont(ofSize: 14)
            let item = NSMutableAttributedString(string: (index == 0 ? "" : "\n") + line,
                attributes: [.font: font, .foregroundColor: NSColor.labelColor, .paragraphStyle: style])
            for credit in ["제안: MY", "제안: SY"] {
                let range = (item.string as NSString).range(of: credit)
                if range.location != NSNotFound { item.addAttribute(.font, value: NSFont.boldSystemFont(ofSize: 14), range: range) }
            }
            content.append(item)
        }
        notes.textStorage?.setAttributedString(content)
        notes.scrollToBeginningOfDocument(nil)
    }

    private func present(_ headline: String, _ message: String, symbol name: String = "info.circle",
                         primary: String? = nil, refresh: String? = "다시 확인", compact: Bool = false) {
        title.stringValue = headline; status.stringValue = message
        symbol.image = NSImage(systemSymbolName: name, accessibilityDescription: nil)
        symbol.contentTintColor = name == "exclamationmark.triangle.fill" ? .systemRed : .controlAccentColor
        details.isHidden = compact; spacer.isHidden = !compact
        buttons.isHidden = primary == nil && refresh == nil
        action.isHidden = primary == nil; action.isEnabled = primary != nil
        action.title = primary ?? "업데이트"
        action.keyEquivalent = primary == nil ? "" : "\r"
        refreshButton.title = refresh ?? "다시 확인"; refreshButton.isEnabled = refresh != nil
        refreshButton.keyEquivalent = primary == nil && refresh != nil ? "\r" : ""
        activity.stopAnimation(nil); activity.isHidden = true; measured.isHidden = true
    }

    func checking(installed: String?) {
        version.stringValue = installed.map { "현재 \($0)" } ?? "설치된 재글을 찾고 있습니다."
        present("업데이트를 확인하고 있습니다", "새 버전이 있으면 달라진 점을 알려 드립니다.", refresh: nil, compact: true)
        showProgress(phase: "버전 확인", fraction: nil)
    }
    func latest(installed: String, target: String) {
        version.stringValue = "현재 \(installed)"
        let message = installed == target ? "최신 버전을 사용하고 있습니다." : "서버보다 새 버전이 설치되어 있습니다."
        present(message, "업데이트할 필요가 없습니다. 이 창을 닫으셔도 됩니다.", symbol: "checkmark.circle.fill", compact: true)
    }
    func available(installed: String, target: String, notes: String) {
        version.stringValue = "현재 \(installed)  →  최신 \(target)"
        setNotes(notes)
        present("새 버전이 있습니다", "문서를 저장하고 재글을 종료한 뒤 업데이트해 주세요.", primary: "업데이트")
    }
    func blocked(_ message: String, retry: Bool = true, compact: Bool = false) {
        present("업데이트할 수 없습니다", message, symbol: "exclamationmark.triangle.fill",
                refresh: retry ? "다시 확인" : nil, compact: compact)
    }
    func checkFailed(_ message: String) {
        present("버전을 확인하지 못했습니다", message, symbol: "exclamationmark.triangle.fill", refresh: "다시 시도", compact: true)
    }
    func failed(_ message: String) {
        present("업데이트를 마치지 못했습니다", message, symbol: "exclamationmark.triangle.fill", primary: "다시 시도")
    }
    func completed(old: String, target: String) {
        version.stringValue = "\(old) → \(target) 업데이트 완료"
        present("업데이트를 마쳤습니다", "‘재글 실행’을 누르시면 새 버전이 열립니다.", symbol: "checkmark.circle.fill", primary: "재글 실행")
    }
    func launchFailed() {
        present("재글을 열지 못했습니다", "재글을 실행하지 못했습니다. 다시 시도해 주세요.", symbol: "exclamationmark.triangle.fill", primary: "재글 실행")
    }
    func beginDownload() {
        present("업데이트 파일을 받고 있습니다", "", symbol: "arrow.down.circle", refresh: nil)
        report(phase: "다운로드", fraction: 0, elapsed: 0)
    }
    func preparing() {
        present("설치를 준비하고 있습니다", "받은 파일의 압축을 풀고 업데이트 정보를 확인하고 있습니다.", refresh: nil)
        showProgress(phase: "설치 준비", fraction: nil)
    }
    func report(phase: String, fraction: Double, elapsed: TimeInterval, detail: String? = nil) {
        let estimate = UpdateEstimate.label(phase: phase, fraction: fraction, elapsed: elapsed)
        let text = (detail.map { $0 + "\n" } ?? "") + estimate
        if detail != nil, title.stringValue != "업데이트를 설치하고 있습니다" {
            title.stringValue = "업데이트를 설치하고 있습니다"
        }
        if status.stringValue == text { return }
        status.stringValue = text
        showProgress(phase: phase, fraction: fraction)
    }
    private func showProgress(phase: String, fraction: Double?) {
        if let fraction, fraction.isFinite, (0...1).contains(fraction) {
            if !activity.isHidden { activity.stopAnimation(nil); activity.isHidden = true }
            measured.isHidden = false
            measured.doubleValue = fraction * 100
        } else {
            measured.isHidden = true
            activity.isHidden = false
            activity.startAnimation(nil)
        }
        progress.setAccessibilityLabel("\(phase) 진행률")
    }
}

@MainActor final class UpdaterDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSOpenSavePanelDelegate {
    private var window: NSWindow!
    private var service: UpdateService?
    private var feed: UpdateService?
    private var release: RemoteRelease?
    private var selected: URL?
    private var chosenApp: URL?
    private var selectingApp = false
    private var installed: String?
    private var busy = false
    private var completed = false
    private var progressPhase: String?
    private lazy var view = UpdateView(image: Bundle.main.url(forResource: "updater", withExtension: "icns").flatMap(NSImage.init(contentsOf:)))

    private func resize(compact: Bool) {
        let target = compact ? UpdateView.compactSize : UpdateView.size
        let minimum = compact ? NSSize(width: 540, height: 205) : NSSize(width: 560, height: 450)
        if window.contentMinSize == minimum { return }
        window.contentMinSize = minimum
        window.setContentSize(target)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu(), item = NSMenuItem(), appMenu = NSMenu()
        appMenu.addItem(withTitle: "재글 업데이트 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.submenu = appMenu; menu.addItem(item); NSApp.mainMenu = menu
        window = NSWindow(contentRect: view.frame,
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "재글 업데이트"; window.delegate = self
        window.contentView = view
        resize(compact: true)
        window.isReleasedWhenClosed = false; window.center()
        view.action.target = self; view.action.action = #selector(update)
        view.refreshButton.target = self; view.refreshButton.action = #selector(refresh)
        window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
        do {
            try UpdaterCore.run("/usr/bin/codesign", ["--verify", "--strict", Bundle.main.bundleURL.path])
            service = try UpdateService(configurationURL: Bundle.main.resourceURL!.appendingPathComponent("update-config.json"))
            refresh()
        } catch {
            view.version.stringValue = "업데이트 앱을 확인하지 못했습니다."
            view.blocked("업데이트 앱을 다시 받은 뒤 실행해 주세요.", retry: false, compact: true)
            resize(compact: true)
        }
    }
    @objc private func refresh() {
        guard !busy, !selectingApp, let service else { return }
        completed = false; release = nil; feed = nil
        let roots = [URL(fileURLWithPath: "/Applications"), FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
        chosenApp = chosenApp.flatMap { try? UpdatePresentation.validateApp($0) }
        selected = chosenApp ?? UpdatePresentation.discoverApp(in: roots, updater: Bundle.main.bundleURL,
            registered: NSWorkspace.shared.urlForApplication(withBundleIdentifier: UpdateIdentity.editor))
        #if UPDATER_UI_TEST
        if chosenApp == nil, let fixture = ProcessInfo.processInfo.environment["HANCRAFT_UPDATER_TEST_APP"] {
            selected = fixture == "NONE" ? nil : try? UpdatePresentation.validateApp(URL(fileURLWithPath: fixture))
        }
        #endif
        installed = selected.flatMap { NSDictionary(contentsOf: $0.appendingPathComponent("Contents/Info.plist"))?["CFBundleShortVersionString"] as? String }
        view.checking(installed: installed)
        resize(compact: true)
        guard selected != nil else {
            view.version.stringValue = "설치된 재글을 찾지 못했습니다."
            view.blocked("응용 프로그램 폴더에서 재글을 선택해 주세요.", retry: false, compact: true)
            promptForApplication()
            return
        }
        Task {
            do {
                let feed = try service.channel(UpdateChannel.of(app: selected!))
                self.feed = feed
                let latest = try await feed.check()
                release = latest
                let text = UpdatePresentation.notes(for: installed, history: latest.history, target: latest.version)
                if let installed {
                    if installed.compare(latest.version, options: .numeric) != .orderedAscending {
                        view.latest(installed: installed, target: latest.version)
                        return
                    }
                    resize(compact: false)
                    view.available(installed: installed, target: latest.version, notes: text)
                    if !latest.supportedVersions.contains(installed) {
                        view.blocked("현재 버전에서는 바로 업데이트할 수 없습니다. 전체 설치 파일을 사용해 주세요.")
                    } else if ProcessInfo.processInfo.operatingSystemVersionString.isEmpty {
                        view.blocked("이 Mac의 macOS 버전을 확인할 수 없습니다.")
                    } else {
                        let os = ProcessInfo.processInfo.operatingSystemVersion
                        let current = "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)"
                        if current.compare(latest.minimumSystemVersion, options: .numeric) == .orderedAscending {
                            view.blocked("업데이트하려면 macOS \(latest.minimumSystemVersion) 이상이 필요합니다.")
                        }
                    }
                } else {
                    view.version.stringValue = "설치된 재글의 버전을 확인하지 못했습니다."
                    view.blocked("먼저 전체 설치 파일로 재글을 설치해 주세요.", compact: true)
                }
            } catch {
                view.checkFailed((error as? UpdateFailure)?.message ?? "인터넷 연결을 확인한 뒤 다시 시도해 주세요.")
            }
        }
    }
    private func promptForApplication() {
        selectingApp = true
        let alert = NSAlert()
        alert.messageText = "설치 위치를 찾을 수 없습니다."
        alert.informativeText = "응용 프로그램 폴더에서 재글을 선택해 주세요."
        alert.addButton(withTitle: "지정"); alert.addButton(withTitle: "취소")
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self else { return }
            if response == .alertFirstButtonReturn { self.chooseApplication() }
            else { self.cancelApplicationSelection() }
        }
    }
    private func cancelApplicationSelection() {
        selectingApp = false
        view.blocked("앱 선택을 취소하셨습니다. ‘다시 확인’을 누르시면 설치 위치를 다시 찾습니다.", compact: true)
    }
    private func chooseApplication() {
        let panel = NSOpenPanel()
        panel.title = "재글 선택"; panel.message = "업데이트할 재글 앱을 선택해 주세요."; panel.prompt = "지정"
        panel.directoryURL = URL(fileURLWithPath: "/Applications")
        panel.allowedContentTypes = [.application]; panel.canChooseFiles = true; panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false; panel.canCreateDirectories = false
        panel.treatsFilePackagesAsDirectories = false; panel.resolvesAliases = false; panel.delegate = self
        panel.beginSheetModal(for: window) { [weak self] response in
            guard let self else { return }
            guard response == .OK, let url = panel.url else { self.cancelApplicationSelection(); return }
            self.selectingApp = false
            do { self.chosenApp = try UpdatePresentation.validateApp(url); self.refresh() }
            catch { self.view.blocked((error as? AppLocationError)?.localizedDescription ?? "재글 앱을 다시 선택해 주세요.", compact: true) }
        }
    }
    func panel(_ sender: Any, validate url: URL) throws { _ = try UpdatePresentation.validateApp(url) }
    @objc private func update() {
        guard !busy, view.action.isEnabled, let app = selected else { return }
        if completed {
            busy = true; view.action.isEnabled = false; view.refreshButton.isEnabled = false
            NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration()) { running, error in
                Task { @MainActor in
                    self.busy = false
                    if running != nil, error == nil { NSApp.terminate(nil) }
                    else { self.view.launchFailed() }
                }
            }
            return
        }
        guard let feed, let release else { return }
        if UpdaterCore.isRunning(app) {
            view.failed("재글이 실행 중입니다. 문서를 저장하고 재글을 종료한 뒤 다시 시도해 주세요.")
            return
        }
        busy = true
        view.beginDownload()
        window.standardWindowButton(.closeButton)?.isEnabled = false
        Task { [self] in
            let fm = FileManager.default
            let work = fm.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("jaegeul-update-\(UUID().uuidString)")
            defer {
                try? fm.removeItem(at: work)
                progressPhase = nil
                busy = false
                window.standardWindowButton(.closeButton)?.isEnabled = true
            }
            do {
                try fm.createDirectory(at: work, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                let archive = work.appendingPathComponent("payload.zip")
                progressPhase = "download"
                let downloadStarted = ProcessInfo.processInfo.systemUptime
                try await feed.download(release, to: archive) { [weak self] fraction in
                    let elapsed = ProcessInfo.processInfo.systemUptime - downloadStarted
                    DispatchQueue.main.async {
                        guard let self, self.busy, self.progressPhase == "download" else { return }
                        self.view.report(phase: "다운로드", fraction: fraction, elapsed: elapsed)
                    }
                }
                progressPhase = "install"
                view.preparing()
                let expectedVersion = release.version
                let old: String = try await withCheckedThrowingContinuation { continuation in
                    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                        let result = Result {
                            let expanded = work.appendingPathComponent("expanded")
                            try UpdaterCore.run("/usr/bin/ditto", ["-x", "-k", archive.path, expanded.path])
                            let core = try UpdaterCore(payload: expanded.appendingPathComponent("payload"))
                            guard core.manifest.targetVersion == expectedVersion else { throw UpdateFailure(message: "다운로드한 업데이트 버전이 일치하지 않습니다.") }
                            let installationStarted = ProcessInfo.processInfo.systemUptime
                            var installationFraction = 0.0
                            var installationMessage = "업데이트를 설치하고 있습니다…"
                            func reportInstallation() {
                                let elapsed = ProcessInfo.processInfo.systemUptime - installationStarted
                                let fraction = installationFraction, message = installationMessage
                                DispatchQueue.main.async {
                                    guard let self, self.busy, self.progressPhase == "install" else { return }
                                    self.view.report(phase: "설치", fraction: fraction, elapsed: elapsed, detail: message)
                                }
                            }
                            return try core.apply(to: app, onProgress: { fraction in
                                installationFraction = fraction; reportInstallation()
                            }, progress: { message in
                                installationMessage = message; reportInstallation()
                            })
                        }
                        continuation.resume(with: result)
                    }
                }
                completed = true; installed = release.version
                progressPhase = nil
                view.completed(old: old, target: release.version)
            } catch {
                let message = (error as? UpdateFailure)?.message
                if let message, message.hasPrefix("업데이트 파일 검사 또는 적용에 실패했습니다.") {
                    view.failed("업데이트 파일을 확인하거나 적용하지 못했습니다. 파일을 다시 받아 시도해 주세요.")
                } else if let message, message.contains("자동 복구하지 못했습니다.") || message.contains("임시 파일을 지우지 못했습니다.") {
                    // Preserve the recovery location. Do not offer to install over a partial result.
                    view.blocked(message)
                } else {
                    view.failed(message ?? "디스크 여유 공간과 폴더 권한을 확인한 뒤 다시 시도해 주세요.")
                }
            }
        }
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if busy { return .terminateCancel }
        return .terminateNow
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window?.makeKeyAndOrderFront(nil)
        if !busy && view.refreshButton.isEnabled { refresh() }
        return true
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { !busy }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

#if !UPDATER_VIEW_TEST
@main struct JaegeulUpdater {
    @MainActor static func main() {
        let application = NSApplication.shared
        let delegate = UpdaterDelegate()
        application.delegate = delegate; application.setActivationPolicy(.regular); application.run()
    }
}
#endif
