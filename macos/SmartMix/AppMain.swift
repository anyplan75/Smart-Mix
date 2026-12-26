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
    private var activity: NSObjectProtocol?
    private var reloadWhenVisible = false
    private var fieldURL = EngineHost.fieldURL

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
        status.maximumNumberOfLines = 8
        status.lineBreakMode = .byWordWrapping
        status.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(status)
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: container.centerYAnchor),
            status.leadingAnchor.constraint(greaterThanOrEqualTo: container.leadingAnchor, constant: 24),
            status.trailingAnchor.constraint(lessThanOrEqualTo: container.trailingAnchor, constant: -24),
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

    // 앱 안 웹 화면은 인쇄가 안 되므로, 인이어 안내 페이지는 기본 브라우저로 엽니다.
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if let url = navigationAction.request.url, url.path == Self.iemGuidePath {
            decisionHandler(.cancel)
            NSWorkspace.shared.open(url)
            return
        }
        decisionHandler(.allow)
    }

    private static let iemGuidePath = "/iem-guide"

    @objc private func openIemGuide(_ sender: Any?) {
        guard let url = URL(string: Self.iemGuidePath, relativeTo: fieldURL)?.absoluteURL else { return }
        NSWorkspace.shared.open(url)
    }

    @objc private func openFieldScreen(_ sender: Any?) {
        webView?.load(URLRequest(url: fieldURL))
    }

    private func installMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Smart Mix 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        let viewItem = NSMenuItem()
        main.addItem(viewItem)
        let viewMenu = NSMenu(title: "보기")
        let field = viewMenu.addItem(withTitle: "현장 화면", action: #selector(openFieldScreen(_:)), keyEquivalent: "1")
        field.target = self
        let guide = viewMenu.addItem(
            withTitle: "개인 인이어(P2) QR 안내 페이지 열기",
            action: #selector(openIemGuide(_:)),
            keyEquivalent: "i"
        )
        guide.keyEquivalentModifierMask = [.command, .shift]
        guide.target = self
        viewItem.submenu = viewMenu
        NSApp.mainMenu = main
    }

    private func startEngineAndShow() {
        engine.ensureRunning { [weak self] result in
            guard let self else { return }
            switch result {
            case .success:
                self.fieldURL = EngineHost.fieldURL
                self.showWeb()
            case .failure(let error):
                let path = self.engine.lastRecordPath
                if path.isEmpty {
                    self.status.stringValue = error.localizedDescription
                } else {
                    self.status.stringValue = error.localizedDescription + "\n기록 파일: " + path
                }
            }
        }
    }

    private func showWeb() {
        guard let window, let container = window.contentView else { return }
        status.removeFromSuperview()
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
}
