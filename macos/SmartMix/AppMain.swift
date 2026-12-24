// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.

import Cocoa
import WebKit

private let appDelegate = AppDelegate()

@main
enum AppMain {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        app.delegate = appDelegate
        app.run()
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, NSWindowDelegate {
    private var window: NSWindow?
    private var webView: WKWebView?
    private let engine = EngineHost()
    private let status = NSTextField(labelWithString: "현장 엔진을 켜는 중…")
    private let chooseButton = NSButton(title: "프로젝트 폴더 선택", target: nil, action: nil)
    private let addressField = NSTextField(string: "")
    private let openRemoteButton = NSButton(title: "현장 화면 열기", target: nil, action: nil)
    private var activity: NSObjectProtocol?
    private var reloadWhenVisible = false
    private var fieldURL = EngineHost.fieldURL
    private let remoteKey = "smartmix.fieldURL"

    func applicationDidFinishLaunching(_ notification: Notification) {
        // 창이 가려져도 현장 화면이 검게 멈추지 않게 합니다.
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiated, .idleDisplaySleepDisabled],
            reason: "Smart Mix 현장 화면"
        )

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Smart Mix"
        window.minSize = NSSize(width: 960, height: 640)
        let pageColor = NSColor(srgbRed: 15 / 255, green: 17 / 255, blue: 21 / 255, alpha: 1)
        window.backgroundColor = pageColor
        window.delegate = self
        window.center()

        let container = NSView(frame: window.contentView!.bounds)
        container.autoresizingMask = [.width, .height]
        status.alignment = .center
        status.textColor = .white
        status.font = .systemFont(ofSize: 16)
        status.translatesAutoresizingMaskIntoConstraints = false
        chooseButton.bezelStyle = .rounded
        chooseButton.target = self
        chooseButton.action = #selector(chooseProjectFolder)
        chooseButton.translatesAutoresizingMaskIntoConstraints = false
        chooseButton.isHidden = true
        addressField.placeholderString = "엔진 맥 주소 예: 192.168.0.10"
        addressField.font = .systemFont(ofSize: 15)
        addressField.translatesAutoresizingMaskIntoConstraints = false
        addressField.isHidden = true
        if let saved = UserDefaults.standard.string(forKey: remoteKey) {
            addressField.stringValue = saved
        }
        openRemoteButton.bezelStyle = .rounded
        openRemoteButton.target = self
        openRemoteButton.action = #selector(openRemoteField)
        openRemoteButton.translatesAutoresizingMaskIntoConstraints = false
        openRemoteButton.isHidden = true
        container.addSubview(status)
        container.addSubview(addressField)
        container.addSubview(openRemoteButton)
        container.addSubview(chooseButton)
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: container.centerYAnchor, constant: -48),
            status.leadingAnchor.constraint(greaterThanOrEqualTo: container.leadingAnchor, constant: 24),
            status.trailingAnchor.constraint(lessThanOrEqualTo: container.trailingAnchor, constant: -24),
            addressField.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            addressField.topAnchor.constraint(equalTo: status.bottomAnchor, constant: 16),
            addressField.widthAnchor.constraint(equalToConstant: 360),
            openRemoteButton.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            openRemoteButton.topAnchor.constraint(equalTo: addressField.bottomAnchor, constant: 12),
            chooseButton.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            chooseButton.topAnchor.constraint(equalTo: openRemoteButton.bottomAnchor, constant: 10),
        ])
        installMenu()
        window.contentView = container
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.window = window

        startEngineAndShow()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        engine.stopIfStartedByApp()
        if let activity {
            ProcessInfo.processInfo.endActivity(activity)
        }
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        reloadWebIfNeeded()
    }

    func windowDidChangeOcclusionState(_ notification: Notification) {
        guard let window else { return }
        if window.occlusionState.contains(.visible) {
            reloadWebIfNeeded()
        } else if webView != nil {
            reloadWhenVisible = true
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.load(URLRequest(url: fieldURL))
    }

    private func installMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu()
        let remote = NSMenuItem(title: "다른 맥 현장 화면 열기", action: #selector(showRemoteConnect), keyEquivalent: "l")
        remote.target = self
        appMenu.addItem(remote)
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Smart Mix 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        NSApp.mainMenu = main
    }

    private func savedRemoteURL() -> URL? {
        guard let raw = UserDefaults.standard.string(forKey: remoteKey) else { return nil }
        return normalizeFieldAddress(raw)
    }

    // 아이폰 앱과 같이, 엔진 맥의 내부망 주소만 받습니다.
    private func normalizeFieldAddress(_ raw: String) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if !text.contains("://") {
            text = "http://\(text)"
        }
        guard var parts = URLComponents(string: text), let host = parts.host, isPrivateLan(host) else {
            return nil
        }
        if parts.scheme?.lowercased() != "http" {
            return nil
        }
        if parts.port == nil {
            parts.port = 8080
        }
        if parts.path.isEmpty {
            parts.path = "/"
        }
        return parts.url
    }

    private func isPrivateLan(_ host: String) -> Bool {
        if host.hasPrefix("192.168.") || host.hasPrefix("10.") { return true }
        let parts = host.split(separator: ".").compactMap { Int($0) }
        return parts.count == 4 && parts[0] == 172 && parts[1] >= 16 && parts[1] <= 31
    }

    @objc private func openRemoteField() {
        guard let url = normalizeFieldAddress(addressField.stringValue) else {
            status.stringValue = "엔진 맥 주소를 다시 확인해 주세요."
            return
        }
        status.stringValue = "현장 화면을 여는 중…"
        engine.probeField(url: url) { [weak self] alive in
            guard let self else { return }
            guard alive else {
                self.status.stringValue = "그 주소에서 현장 화면을 찾지 못했습니다. 엔진 맥과 같은 와이파이인지 확인하세요."
                self.setConnectControlsHidden(false)
                return
            }
            UserDefaults.standard.set(url.absoluteString, forKey: self.remoteKey)
            self.fieldURL = url
            self.showWeb()
        }
    }

    @objc private func showRemoteConnect() {
        webView?.removeFromSuperview()
        webView = nil
        guard let container = window?.contentView else { return }
        if status.superview == nil { container.addSubview(status) }
        if addressField.superview == nil { container.addSubview(addressField) }
        if openRemoteButton.superview == nil { container.addSubview(openRemoteButton) }
        if chooseButton.superview == nil { container.addSubview(chooseButton) }
        status.stringValue = "엔진이 켜진 맥의 주소를 넣으세요."
        setConnectControlsHidden(false)
    }

    @objc private func chooseProjectFolder() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.directoryURL = realHomeDirectory().appendingPathComponent("Dev/Smart-Mix")
        panel.message = "Smart-Mix 프로젝트 폴더를 고르세요."
        panel.prompt = "이 폴더 사용"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try engine.rememberProjectRoot(url)
        } catch {
            showFailure(error)
            return
        }
        chooseButton.isHidden = true
        status.stringValue = "현장 엔진을 켜는 중…"
        startEngineAndShow()
    }

    private func startEngineAndShow() {
        engine.ensureRunning { [weak self] result in
            guard let self else { return }
            switch result {
            case .success:
                self.fieldURL = EngineHost.fieldURL
                self.showWeb()
            case .failure(let error):
                self.showFailure(error)
            }
        }
    }

    private func showFailure(_ error: Error) {
        let hostError = error as? EngineHostError
        if hostError?.needsProjectChoice == true, let saved = savedRemoteURL() {
            engine.probeField(url: saved) { [weak self] alive in
                guard let self else { return }
                if alive {
                    self.fieldURL = saved
                    self.showWeb()
                    return
                }
                self.presentConnectFailure(error)
            }
            return
        }
        presentConnectFailure(error)
    }

    private func presentConnectFailure(_ error: Error) {
        status.stringValue = error.localizedDescription
        let hostError = error as? EngineHostError
        setConnectControlsHidden(!(hostError?.needsProjectChoice ?? false))
    }

    private func setConnectControlsHidden(_ hidden: Bool) {
        chooseButton.isHidden = hidden
        addressField.isHidden = hidden
        openRemoteButton.isHidden = hidden
    }

    private func showWeb() {
        guard let window, let container = window.contentView else { return }
        status.removeFromSuperview()
        chooseButton.removeFromSuperview()
        addressField.removeFromSuperview()
        openRemoteButton.removeFromSuperview()
        let web = WKWebView(frame: container.bounds, configuration: WKWebViewConfiguration())
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        container.addSubview(web)
        web.load(URLRequest(url: fieldURL))
        webView = web
        reloadWhenVisible = false
    }

    private func reloadWebIfNeeded() {
        guard let webView, let window else { return }
        guard window.occlusionState.contains(.visible) else {
            reloadWhenVisible = true
            return
        }
        if reloadWhenVisible || webView.url == nil {
            reloadWhenVisible = false
            webView.load(URLRequest(url: fieldURL))
        }
    }

    private func realHomeDirectory() -> URL {
        if let pw = getpwuid(getuid()) {
            return URL(fileURLWithPath: String(cString: pw.pointee.pw_dir), isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
    }
}
