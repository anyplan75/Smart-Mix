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
    private var activity: NSObjectProtocol?
    private var reloadWhenVisible = false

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
        container.addSubview(status)
        container.addSubview(chooseButton)
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: container.centerYAnchor, constant: -18),
            chooseButton.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            chooseButton.topAnchor.constraint(equalTo: status.bottomAnchor, constant: 16),
        ])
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
        webView.load(URLRequest(url: EngineHost.fieldURL))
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
                self.showWeb()
            case .failure(let error):
                self.showFailure(error)
            }
        }
    }

    private func showFailure(_ error: Error) {
        status.stringValue = error.localizedDescription
        let hostError = error as? EngineHostError
        chooseButton.isHidden = !(hostError?.needsProjectChoice ?? false)
    }

    private func showWeb() {
        guard let window, let container = window.contentView else { return }
        status.removeFromSuperview()
        chooseButton.removeFromSuperview()
        let web = WKWebView(frame: container.bounds, configuration: WKWebViewConfiguration())
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        container.addSubview(web)
        web.load(URLRequest(url: EngineHost.fieldURL))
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
            webView.load(URLRequest(url: EngineHost.fieldURL))
        }
    }

    private func realHomeDirectory() -> URL {
        if let pw = getpwuid(getuid()) {
            return URL(fileURLWithPath: String(cString: pw.pointee.pw_dir), isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
    }
}
